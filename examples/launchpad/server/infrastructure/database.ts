import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

export type Row = Record<string, string | number | null>;
export interface Database {
  query(sql: string, values?: (string | number)[]): Promise<Row[]>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}
interface Pool {
  query(sql: string, values?: (string | number)[]): Promise<{ rows: Row[] }>;
  end(): Promise<void>;
  on(event: "error", listener: (error: Error) => void): void;
}
export async function openDatabase(name: string, envKey = "DATABASE_URL", path?: string): Promise<Database> {
  const url = process.env[envKey];
  
  if (url && !path) {
    let PoolClass: new (config: { connectionString: string; connectionTimeoutMillis: number; max: number; statement_timeout: number }) => Pool;
    try { PoolClass = (createRequire(import.meta.url)("pg") as { Pool: typeof PoolClass }).Pool; }
    catch { throw new Error("PostgreSQL is configured, but pg is missing. Run npm install pg before starting."); }
    const pool = new PoolClass({ connectionString: url, connectionTimeoutMillis: 5000, max: 10, statement_timeout: 10000 });
    pool.on("error", (error) => console.error("PostgreSQL pool error:", error.message));
    try { await pool.query("SELECT 1"); } catch (error) { await pool.end(); throw error; }
    if (process.env.NODE_ENV !== "test") console.info("Storage: PostgreSQL via " + envKey);
    return { query: async (sql, values) => (await pool.query(sql, values)).rows, exec: async (sql) => { await pool.query(sql); }, close: () => pool.end() };
  }
  const location = path ?? join(process.cwd(), "data", name + ".db");
  if (!path) await mkdir(join(process.cwd(), "data"), { recursive: true });
  const db = new DatabaseSync(location, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  if (!path && process.env.NODE_ENV !== "test") console.info("Storage: SQLite at " + location);
  return {
    query: async (sql, values = []) => {
      const parameters: (string | number)[] = [];
      const sqliteSql = sql.replace(/\$(\d+)/g, (_, index: string) => { const value = values[Number(index) - 1]; if (value === undefined) throw new Error("Missing SQL parameter."); parameters.push(value); return "?"; });
      return db.prepare(sqliteSql).all(...parameters) as Row[];
    },
    exec: async (sql) => { db.exec(sql); },
    close: async () => { db.close(); },
  };
}
