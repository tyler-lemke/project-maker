# Review starter updates

Managed upgrades require a version 2 project-maker.json and its captured artifact baseline. Keep exported artifacts or a durable `--cache`; OS temporary caches can disappear. Legacy v1 starters need an explicitly captured migration baseline rather than an inferred ownership inventory.

Materialize the desired setup into a separate project and retain its artifact ID. To include a target lock, opt into installation first. Then:

```sh
pmake upgrade plan ./my-project --to TARGET_ARTIFACT --out upgrade.json
# Inspect every before/after hash and write/remove/keep/conflict action.
pmake upgrade plan ./my-project --to TARGET_ARTIFACT --keep-local src/App.tsx --out resolved.json
pmake upgrade apply resolved.json
cd my-project
npm install
npm run check
npm run build
```

The review includes bounded text previews of base/local/target content. Binary/large files and exhausted preview budgets carry an inspection note; export/read the corresponding artifacts before accepting those actions. The review compares three versions: captured baseline, local bytes and desired artifact. Unchanged owned files may update; local edits survive when the target is unchanged; edits on both sides produce conflicts. `--keep-local` records explicit choices. Application files outside the captured inventory, credentials, runtime state and data are outside the update inventory. A colliding foreign file is a conflict.

Framework, topology, storage, feature-set, database migration and selected framework/database major changes require a manual migration. Automatic apply does not run migrations or dependency installation. Source changes invalidate prior installation status.

Apply checks the full review hash and rereads all preconditions before writing. Stale reviews and linked files fail. Original source bytes and the review are saved under .project-maker/upgrade-…; each completed file action is journaled there. The original completion manifest stays immutable, while project-maker.state.json advances the managed baseline only after successful application.

This is a journaled multi-file update, not a crash-atomic filesystem transaction. Interrupted updates preserve completed files, backups and a progress record; inspect them and create a new review before continuing. Avoid editing files concurrently during application. Guards reduce accidental overwrites but do not provide an OS-level transaction against concurrent malicious filesystem changes.

## Reviewing and applying in the workbench

In the interface, the Inspect screen can review and apply the same upgrade: read the cache inventory, open the target artifact, type the project folder under _Upgrade project at_ and choose _Review upgrade to this artifact_. The screen shows the engine's own review: each file's action (write, remove, conflict, or kept by you) with its base, local and target digests, bounded text previews of all three versions (control sequences are removed from what is displayed and the preview says so; the engine's review and its digest still hold the raw bytes), and the note for binary, large or over-budget files that no full diff is shown. Manual migration blockers are listed first and Apply stays unavailable while any exist. A conflict is resolved only by choosing keep-local on that file, which asks the engine to rebuild the review: its new digest and actions are shown before Apply is offered again. Focus starts on _Back_. Opening or moving through a review reads files and changes nothing; the interface never interprets preview text or invents a merge.

Apply delegates to `applyUpgrade` through a journaled operation (`startUpgrade`/`applyUpgradeOperation`, also used by `upgrade apply`). It takes the project's `.project-maker/operation.lock` before the first precondition check and holds it until the managed state has advanced, so an install, a retry and an upgrade cannot run at once; a held or abandoned lock is refused and left untouched (`runs release-lock` handles an abandoned one). The engine still rereads the whole review, so a stale review, a changed file or a link fails even if the interface is bypassed, and blockers or conflicts fail with `UPGRADE_REVIEW_REQUIRED`. It does not run npm, migrations, a database or anything in the cloud. The run's history records a preview-free audit (review, project, baseline, target and state ids, explicit keep-local choices, and each file's action and hashes), `upgrade.finished` with `applied`, `partial` or `failed`, and a result that names the project and the recovery backup. Local file text appears only in the project's own backup folder.

Stopping is cooperative: Esc or Ctrl+C asks the engine to stop before the next file action. Files already written stay written, the backup, `review.json` and `progress.json` stay, the managed baseline does not advance, and nothing is rolled back. The result lists the completed actions and the backup path; build a new review before continuing. A source upgrade is never labelled installed, migrated or runtime-verified.
