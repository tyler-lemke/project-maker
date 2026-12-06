import { titleOf } from "../domain/profile.js";
import type { FileMap, TemplateContext } from "./types.js";
import { jsonFile } from "./types.js";

export function mobileFiles(ctx: TemplateContext): FileMap {
  const name = ctx.recommendation.profile.name;
  return {
    "index.ts":
      'import { registerRootComponent } from "expo";\nimport App from "./App";\nregisterRootComponent(App);\n',
    "app.json": jsonFile({
      expo: {
        name: titleOf(name),
        slug: name,
        version: "1.0.0",
        orientation: "portrait",
        userInterfaceStyle: "dark",
        ios: { supportsTablet: true },
        web: { bundler: "metro" },
      },
    }),
    "tsconfig.json": jsonFile({
      extends: "expo/tsconfig.base",
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        lib: ["ES2023", "DOM"],
        types: ["node"],
      },
      include: [
        "App.tsx",
        "index.ts",
        "src",
        "shared",
        "tests",
        "vitest.config.ts",
      ],
    }),
    "src/storage.ts": `import { Platform } from "react-native";
import { Directory, File, Paths } from "expo-file-system";
import { parseTasks, type Task } from "../shared/tasks";
const key = ${JSON.stringify(name + ":tasks")};
async function snapshots(directory: Directory): Promise<File[]> {
  if (!directory.exists) return [];
  return (await directory.list()).filter((entry): entry is File => entry instanceof File && /^snapshot-\\d+\\.json$/.test(entry.name)).sort((a,b)=>a.name>b.name?-1:a.name<b.name?1:0);
}
export async function loadTasks(): Promise<Task[]> {
  if (Platform.OS === "web") { const text = localStorage.getItem(key); return text === null ? [] : parseTasks(JSON.parse(text)); }
  const files = await snapshots(new Directory(Paths.document, "task-snapshots"));
  if (!files.length) return [];
  for (const file of files) { try { return parseTasks(JSON.parse(await file.text())); } catch { /* Recover from an interrupted new snapshot using the prior complete snapshot. */ } }
  throw new Error("Saved task snapshots are invalid. Inspect your data before retrying.");
}
export async function saveTasks(tasks: Task[]): Promise<void> {
  const text = JSON.stringify(tasks);
  if (Platform.OS === "web") { localStorage.setItem(key, text); return; }
  const directory = new Directory(Paths.document, "task-snapshots");
  await directory.create({ idempotent: true });
  const previous = await snapshots(directory);
  const latest = Number(previous[0]?.name.replace(/^snapshot-|\\.json$/g, "") ?? 0);
  const version = Math.max(Date.now(), latest + 1).toString().padStart(16,"0");
  const file = new File(directory, "snapshot-" + version + ".json");
  await file.create({ overwrite: false });
  await file.write(text);
  parseTasks(JSON.parse(await file.text()));
  // New files never replace an old committed snapshot. Keep three recovery generations.
  for (const stale of previous.slice(2)) { try { await stale.delete(); } catch { /* Retention cleanup must not turn a committed save into a failed mutation. */ } }
}
`,
    "App.tsx": `import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { createTask, updateTask, type Task } from "./shared/tasks";
import { loadTasks, saveTasks } from "./src/storage";

function Workspace() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [title, setTitle] = useState("");
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function load() { try { const saved = await loadTasks(); setTasks(saved); setReady(true); setError(""); } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to open your workspace."); } }
  useEffect(() => { let active = true; loadTasks().then((saved) => { if (active) { setTasks(saved); setReady(true); } }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "Unable to load."); }); return () => { active = false; }; }, []);
  async function commit(next: Task[]) { if (pending || !ready) return; setPending(true); setError(""); try { await saveTasks(next); setTasks(next); setTitle(""); } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to save. Try again."); } finally { setPending(false); } }
  const done = tasks.filter((task) => task.completed).length;
  return <SafeAreaView style={styles.safe}><KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.safe}><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
    <View style={styles.top}><Text style={styles.logo}>◈ ${titleOf(name)}</Text><Text style={styles.tag}>YOUR SPACE</Text></View>
    <Text style={styles.eyebrow}>SMALL STEPS. GOOD THINGS.</Text><Text style={styles.heading}>Make room for{ "\\n" }what comes next.</Text><Text style={styles.subtitle}>A clear space for your ideas and your next move.</Text>
    <View style={styles.stats}><View style={styles.stat}><Text style={styles.statValue}>{tasks.length.toString().padStart(2,"0")}</Text><Text style={styles.statLabel}>Ideas in motion</Text></View><View style={styles.stat}><Text style={styles.statValue}>{done.toString().padStart(2,"0")}</Text><Text style={styles.statLabel}>Made it happen</Text></View></View>
    <View style={styles.card}><Text style={styles.cardTitle}>Your next moves</Text><TextInput accessibilityLabel="New task" placeholder="What would you like to make happen?" placeholderTextColor="#778168" value={title} onChangeText={setTitle} maxLength={200} editable={ready && !pending} style={styles.input}/><Pressable accessibilityRole="button" disabled={!ready || pending || !title.trim()} style={[styles.add,(!ready||pending||!title.trim())&&styles.disabled]} onPress={() => { try { void commit([createTask(title, Date.now().toString(36)+Math.random().toString(36).slice(2),new Date().toISOString()), ...tasks]); } catch (reason) { setError(reason instanceof Error ? reason.message : "Invalid task."); } }}><Text style={styles.addText}>{pending?"Saving…":"Add a task  ↗"}</Text></Pressable>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}{!ready && !!error && <Pressable accessibilityRole="button" onPress={() => void load()}><Text style={styles.link}>Retry loading</Text></Pressable>}
    {!ready&&!error ? <Text style={styles.empty}>Opening your workspace…</Text> : tasks.length===0 ? <Text style={styles.empty}>A little room for possibility.{"\\n"}Add your first task and take the next step.</Text> : tasks.map((task) => <View key={task.id} style={styles.row}><Pressable accessibilityRole="checkbox" accessibilityState={{checked:task.completed,disabled:pending}} accessibilityLabel={"Complete " + task.title} disabled={pending} style={styles.taskButton} onPress={() => void commit(tasks.map((item) => item.id===task.id?updateTask(item,!item.completed):item))}><Text style={styles.checkbox}>{task.completed?"☑":"□"}</Text><Text style={[styles.task,task.completed&&styles.completed]}>{task.title}</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={"Delete "+task.title} disabled={pending} onPress={() => void commit(tasks.filter((item) => item.id!==task.id))} style={styles.remove}><Text style={styles.removeText}>×</Text></Pressable></View>)}
    <Text style={styles.note}>Every small step counts.</Text></View><Text style={styles.footer}>Make something you care about.  ✳</Text>
  </ScrollView></KeyboardAvoidingView></SafeAreaView>;
}
export default function App() { return <SafeAreaProvider><Workspace /></SafeAreaProvider>; }
const styles = StyleSheet.create({safe:{flex:1,backgroundColor:"#111410"},content:{padding:25,paddingTop:20,maxWidth:640,width:"100%",alignSelf:"center"},top:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",marginBottom:48},logo:{color:"#e6d6a9",fontSize:17,fontWeight:"600"},tag:{fontSize:8,color:"#828d6e",letterSpacing:1.5},eyebrow:{fontSize:9,letterSpacing:2,color:"#b4a579",marginBottom:17},heading:{fontSize:36,lineHeight:43,letterSpacing:-1.3,color:"#e7ebdf",fontWeight:"500"},subtitle:{fontSize:12,lineHeight:20,color:"#889578",marginTop:15},stats:{flexDirection:"row",gap:12,marginVertical:29},stat:{flex:1,backgroundColor:"#20271a",borderWidth:1,borderColor:"#3c4731",padding:21,borderRadius:8},statValue:{fontSize:34,color:"#d5dfbb"},statLabel:{fontSize:10,color:"#8f9d7b",marginTop:8},card:{backgroundColor:"#191e15",borderWidth:1,borderColor:"#37422a",borderRadius:10,padding:20},cardTitle:{color:"#d9e1cd",fontSize:17,fontWeight:"500",marginBottom:20},input:{borderWidth:1,borderColor:"#3b4930",borderRadius:6,padding:14,backgroundColor:"#11170e",fontSize:12,color:"#e5ebdb",marginBottom:11},add:{backgroundColor:"#dfb869",padding:15,borderRadius:5,alignItems:"center"},addText:{color:"#292615",fontSize:12,fontWeight:"600"},disabled:{opacity:.4},empty:{color:"#8a9a76",fontSize:12,lineHeight:23,textAlign:"center",paddingVertical:38},row:{flexDirection:"row",alignItems:"center",borderBottomWidth:1,borderBottomColor:"#303c24"},taskButton:{flex:1,flexDirection:"row",alignItems:"center",paddingVertical:17,gap:10},checkbox:{color:"#d4b36f",fontSize:25},task:{color:"#d4dfc5",fontSize:13,flex:1},completed:{color:"#718263",textDecorationLine:"line-through"},remove:{padding:14},removeText:{color:"#829573",fontSize:24},note:{fontSize:9,color:"#768c62",paddingTop:19},footer:{color:"#657b52",fontSize:10,textAlign:"center",paddingVertical:30},error:{color:"#efb6a0",fontSize:12,marginVertical:15,lineHeight:19},link:{color:"#dfb869",fontSize:12,paddingVertical:8}});
`,
  };
}
