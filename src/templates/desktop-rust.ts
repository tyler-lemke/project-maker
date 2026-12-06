import type { Catalog } from "../domain/catalog.js";
import type { FileMap } from "./types.js";

/**
 * Rust sources for the Tauri desktop starter. Kept to the standard library plus
 * serde so the core compiles quickly and has no UI or framework dependency.
 * String.raw keeps Rust escapes such as \" intact; tokens are replaced after.
 */
export function desktopRustFiles(
  name: string,
  versions: Catalog["versions"],
): FileMap {
  const core = `${name}-core`;
  const shell = `${name}-desktop`;
  const coreIdent = `${name.replaceAll("-", "_")}_core`;
  const fill = (source: string): string =>
    source
      .replaceAll("__CORE__", core)
      .replaceAll("__SHELL__", shell)
      .replaceAll("__CORE_IDENT__", coreIdent)
      .replaceAll("__RUST__", versions.rust)
      .replaceAll("__TAURI__", versions.tauri)
      .replaceAll("__TAURI_BUILD__", versions.tauriBuild)
      .replaceAll("__SERDE__", versions.serde)
      .replaceAll("__SERDE_JSON__", versions.serdeJson);
  const files: FileMap = {
    "rust-toolchain.toml": String.raw`[toolchain]
channel = "__RUST__"
components = ["clippy", "rustfmt"]
`,
    "Cargo.toml": String.raw`# Virtual workspace: a UI-free core crate and the Tauri shell.
# Commit Cargo.lock (it is an application) and build with --locked in CI.
[workspace]
resolver = "2"
members = ["crates/core", "src-tauri"]

[workspace.package]
version = "0.1.0"
edition = "2021"

[profile.release]
codegen-units = 1
lto = true
strip = true
`,
    "crates/core/Cargo.toml": String.raw`[package]
name = "__CORE__"
description = "Task rules and persistence. No UI or framework code."
version.workspace = true
edition.workspace = true
publish = false

[dependencies]
serde = { version = "__SERDE__", features = ["derive"] }
serde_json = "__SERDE_JSON__"
`,
    "crates/core/src/lib.rs": String.raw`//! Task rules and persistence. Nothing here knows about Tauri or the web view,
//! so every rule is covered by plain "cargo test" without a window system.
#![forbid(unsafe_code)]

mod clock;
mod store;
mod tasks;

pub use clock::rfc3339_from_unix;
pub use store::{FileStore, StoreError};
pub use tasks::{
    add_task, normalize_title, remove_task, set_completed, Task, TaskError, MAX_TITLE_CHARS,
};
`,
    "crates/core/src/tasks.rs": String.raw`//! The task rules. Every function is a pure function of its inputs.

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::clock::rfc3339_from_unix;

/// The longest title, in characters, a task may have.
pub const MAX_TITLE_CHARS: usize = 200;

/// A task as stored on disk and sent to the frontend (camelCase field names).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub completed: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskError {
    InvalidTitle,
    NotFound,
}

impl fmt::Display for TaskError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidTitle => {
                write!(formatter, "Use a title between 1 and {MAX_TITLE_CHARS} characters.")
            }
            Self::NotFound => write!(formatter, "Task not found."),
        }
    }
}

impl std::error::Error for TaskError {}

/// Trims a title and checks its length. The frontend checks the same rule for
/// fast feedback; this function is the authority.
pub fn normalize_title(raw: &str) -> Result<String, TaskError> {
    let title = raw.trim();
    let length = title.chars().count();
    if length == 0 || length > MAX_TITLE_CHARS {
        return Err(TaskError::InvalidTitle);
    }
    Ok(title.to_string())
}

fn next_id(tasks: &[Task]) -> String {
    let highest = tasks
        .iter()
        .filter_map(|task| task.id.strip_prefix("task-")?.parse::<u64>().ok())
        .max()
        .unwrap_or(0);
    format!("task-{}", highest.saturating_add(1))
}

/// Returns the tasks with a new incomplete task first.
pub fn add_task(tasks: &[Task], title: &str, now_unix: u64) -> Result<Vec<Task>, TaskError> {
    let task = Task {
        id: next_id(tasks),
        title: normalize_title(title)?,
        completed: false,
        created_at: rfc3339_from_unix(now_unix),
    };
    let mut next = Vec::with_capacity(tasks.len() + 1);
    next.push(task);
    next.extend_from_slice(tasks);
    Ok(next)
}

/// Returns the tasks with one task's completion changed.
pub fn set_completed(tasks: &[Task], id: &str, completed: bool) -> Result<Vec<Task>, TaskError> {
    if !tasks.iter().any(|task| task.id == id) {
        return Err(TaskError::NotFound);
    }
    Ok(tasks
        .iter()
        .map(|task| {
            if task.id == id {
                Task { completed, ..task.clone() }
            } else {
                task.clone()
            }
        })
        .collect())
}

/// Returns the tasks without the one with this id.
pub fn remove_task(tasks: &[Task], id: &str) -> Result<Vec<Task>, TaskError> {
    if !tasks.iter().any(|task| task.id == id) {
        return Err(TaskError::NotFound);
    }
    Ok(tasks.iter().filter(|task| task.id != id).cloned().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: &str, title: &str) -> Task {
        Task {
            id: id.to_string(),
            title: title.to_string(),
            completed: false,
            created_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    #[test]
    fn trims_titles() {
        assert_eq!(normalize_title("  Ship  "), Ok("Ship".to_string()));
    }

    #[test]
    fn rejects_blank_and_oversized_titles() {
        assert_eq!(normalize_title(""), Err(TaskError::InvalidTitle));
        assert_eq!(normalize_title("   "), Err(TaskError::InvalidTitle));
        assert!(normalize_title(&"x".repeat(MAX_TITLE_CHARS)).is_ok());
        assert_eq!(
            normalize_title(&"x".repeat(MAX_TITLE_CHARS + 1)),
            Err(TaskError::InvalidTitle)
        );
    }

    #[test]
    fn counts_characters_not_bytes() {
        assert!(normalize_title(&"é".repeat(MAX_TITLE_CHARS)).is_ok());
    }

    #[test]
    fn adds_newest_first_with_increasing_ids() {
        let first = add_task(&[], "One", 0).unwrap();
        let second = add_task(&first, "Two", 1_000_000_000).unwrap();
        assert_eq!(second.len(), 2);
        assert_eq!(second[0].title, "Two");
        assert_eq!(second[0].id, "task-2");
        assert_eq!(second[0].created_at, "2001-09-09T01:46:40Z");
        assert_eq!(second[1].id, "task-1");
        assert_eq!(first[0].created_at, "1970-01-01T00:00:00Z");
        assert!(!second[0].completed);
    }

    #[test]
    fn ignores_foreign_ids_when_numbering() {
        let tasks = [task("imported", "A"), task("task-7", "B")];
        assert_eq!(add_task(&tasks, "C", 0).unwrap()[0].id, "task-8");
    }

    #[test]
    fn rejects_an_invalid_title_without_changing_anything() {
        let tasks = [task("task-1", "A")];
        assert_eq!(add_task(&tasks, " ", 0), Err(TaskError::InvalidTitle));
        assert_eq!(tasks.len(), 1);
    }

    #[test]
    fn completes_a_task_without_mutating_the_original() {
        let tasks = [task("task-1", "A"), task("task-2", "B")];
        let done = set_completed(&tasks, "task-2", true).unwrap();
        assert!(done[1].completed);
        assert!(!done[0].completed);
        assert!(!tasks[1].completed);
    }

    #[test]
    fn removes_only_the_requested_task() {
        let tasks = [task("task-1", "A"), task("task-2", "B")];
        let remaining = remove_task(&tasks, "task-1").unwrap();
        assert_eq!(remaining, vec![task("task-2", "B")]);
    }

    #[test]
    fn reports_unknown_tasks() {
        assert_eq!(set_completed(&[], "missing", true), Err(TaskError::NotFound));
        assert_eq!(remove_task(&[], "missing"), Err(TaskError::NotFound));
    }

    #[test]
    fn serializes_with_the_names_the_frontend_expects() {
        let text = serde_json::to_string(&task("task-1", "A")).unwrap();
        assert!(text.contains("\"createdAt\""));
        assert!(!text.contains("created_at"));
    }
}
`,
    "crates/core/src/clock.rs": String.raw`//! Formats timestamps without a date library: the shell passes whole seconds
//! since the Unix epoch and the core renders them as RFC 3339 in UTC.

/// Formats seconds since 1970-01-01T00:00:00Z as an RFC 3339 UTC timestamp.
pub fn rfc3339_from_unix(seconds: u64) -> String {
    let days = (seconds / 86_400) as i64;
    let remainder = seconds % 86_400;
    let hour = remainder / 3_600;
    let minute = remainder % 3_600 / 60;
    let second = remainder % 60;

    // Days since the epoch to a civil date (Howard Hinnant's algorithm).
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 { month_index + 3 } else { month_index - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(test)]
mod tests {
    use super::rfc3339_from_unix;

    #[test]
    fn formats_known_instants() {
        assert_eq!(rfc3339_from_unix(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339_from_unix(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(rfc3339_from_unix(1_000_000_000), "2001-09-09T01:46:40Z");
        assert_eq!(rfc3339_from_unix(1_767_225_600), "2026-01-01T00:00:00Z");
        assert_eq!(rfc3339_from_unix(4_102_444_799), "2099-12-31T23:59:59Z");
    }

    #[test]
    fn handles_leap_day_boundaries() {
        assert_eq!(rfc3339_from_unix(951_782_399), "2000-02-28T23:59:59Z");
        assert_eq!(rfc3339_from_unix(951_868_800), "2000-03-01T00:00:00Z");
    }
}
`,
    "crates/core/src/store.rs": String.raw`//! One JSON file, replaced atomically. A corrupt file is reported and left
//! untouched so a bad value is never silently overwritten.

use std::fmt;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::tasks::Task;

#[derive(Debug)]
pub enum StoreError {
    Io(io::Error),
    Corrupt,
}

impl fmt::Display for StoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(error) => write!(formatter, "The task file could not be read or written: {error}"),
            Self::Corrupt => write!(
                formatter,
                "Saved tasks are invalid. Inspect the data file before retrying."
            ),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<io::Error> for StoreError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

pub struct FileStore {
    path: PathBuf,
}

impl FileStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    /// A missing file is an empty list. Unreadable JSON is an error.
    pub fn load(&self) -> Result<Vec<Task>, StoreError> {
        match fs::read_to_string(&self.path) {
            Ok(text) => serde_json::from_str(&text).map_err(|_| StoreError::Corrupt),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(error) => Err(StoreError::Io(error)),
        }
    }

    /// Writes a sibling temporary file, flushes it, then renames it into place.
    pub fn save(&self, tasks: &[Task]) -> Result<(), StoreError> {
        let mut bytes = serde_json::to_vec_pretty(tasks)
            .map_err(|error| StoreError::Io(io::Error::new(io::ErrorKind::InvalidData, error)))?;
        bytes.push(b'\n');
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        write_atomic(&self.path, &bytes)?;
        Ok(())
    }
}

fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?;
    let mut temporary_name = name.to_os_string();
    temporary_name.push(".tmp");
    let temporary = path.with_file_name(temporary_name);
    let result = write_and_sync(&temporary, bytes).and_then(|()| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn write_and_sync(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = fs::File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::add_task;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn scratch() -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "app-core-test-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn starts_empty_when_nothing_is_saved() {
        let directory = scratch();
        let store = FileStore::new(directory.join("tasks.json"));
        assert!(store.load().unwrap().is_empty());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn saves_in_a_new_folder_and_loads_the_same_tasks() {
        let directory = scratch();
        let path = directory.join("nested").join("tasks.json");
        let store = FileStore::new(&path);
        let tasks = add_task(&[], "Ship", 0).unwrap();
        store.save(&tasks).unwrap();
        assert_eq!(store.load().unwrap(), tasks);
        assert!(!directory.join("nested").join("tasks.json.tmp").exists());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn replaces_the_previous_contents() {
        let directory = scratch();
        let store = FileStore::new(directory.join("tasks.json"));
        let first = add_task(&[], "One", 0).unwrap();
        store.save(&first).unwrap();
        let second = add_task(&first, "Two", 0).unwrap();
        store.save(&second).unwrap();
        assert_eq!(store.load().unwrap().len(), 2);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn refuses_corrupt_data_without_overwriting_it() {
        let directory = scratch();
        let path = directory.join("tasks.json");
        fs::write(&path, "broken").unwrap();
        let store = FileStore::new(&path);
        assert!(matches!(store.load(), Err(StoreError::Corrupt)));
        assert_eq!(fs::read_to_string(&path).unwrap(), "broken");
        let _ = fs::remove_dir_all(directory);
    }
}
`,
    "src-tauri/Cargo.toml": String.raw`[package]
name = "__SHELL__"
description = "Tauri shell: windows, commands and the app-data location."
version.workspace = true
edition.workspace = true
publish = false

[build-dependencies]
tauri-build = { version = "=__TAURI_BUILD__", features = [] }

[dependencies]
tauri = { version = "=__TAURI__", features = [] }
__CORE__ = { path = "../crates/core" }
`,
    "src-tauri/build.rs": String.raw`fn main() {
    tauri_build::build();
}
`,
    "src-tauri/src/main.rs": String.raw`// Hides the extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use __CORE_IDENT__ as tasks;
use tauri::{Manager, State};

struct AppState {
    store: Mutex<tasks::FileStore>,
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

/// One read-modify-write under the lock, so simultaneous commands cannot lose updates.
fn update(
    state: &State<'_, AppState>,
    change: impl FnOnce(&[tasks::Task]) -> Result<Vec<tasks::Task>, tasks::TaskError>,
) -> Result<Vec<tasks::Task>, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "The task store is unavailable.".to_string())?;
    let current = store.load().map_err(|error| error.to_string())?;
    let next = change(&current).map_err(|error| error.to_string())?;
    store.save(&next).map_err(|error| error.to_string())?;
    Ok(next)
}

#[tauri::command]
fn list_tasks(state: State<'_, AppState>) -> Result<Vec<tasks::Task>, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "The task store is unavailable.".to_string())?;
    store.load().map_err(|error| error.to_string())
}

#[tauri::command]
fn create_task(state: State<'_, AppState>, title: String) -> Result<Vec<tasks::Task>, String> {
    update(&state, |current| tasks::add_task(current, &title, now_unix()))
}

#[tauri::command]
fn set_task_completed(
    state: State<'_, AppState>,
    id: String,
    completed: bool,
) -> Result<Vec<tasks::Task>, String> {
    update(&state, |current| tasks::set_completed(current, &id, completed))
}

#[tauri::command]
fn delete_task(state: State<'_, AppState>, id: String) -> Result<Vec<tasks::Task>, String> {
    update(&state, |current| tasks::remove_task(current, &id))
}

fn main() {
    let result = tauri::Builder::default()
        .setup(|app| {
            // The operating system's per-user app-data folder; created on the first save.
            let directory = app.path().app_data_dir()?;
            app.manage(AppState {
                store: Mutex::new(tasks::FileStore::new(directory.join("tasks.json"))),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_tasks,
            create_task,
            set_task_completed,
            delete_task
        ])
        .run(tauri::generate_context!());
    if let Err(error) = result {
        eprintln!("The application stopped unexpectedly: {error}");
        std::process::exit(1);
    }
}
`,
  };
  return Object.fromEntries(
    Object.entries(files).map(([path, source]) => [path, fill(source)]),
  );
}
