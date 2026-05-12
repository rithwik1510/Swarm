import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { Database } from "bun:sqlite";
import { eq, desc, inArray } from "drizzle-orm";
import { sessions, turns, workers, sessionErrors, type NewSession, type NewTurn, type NewWorker, type NewSessionError, type Session, type Turn, type Worker, type SessionError } from "./schema.ts";

export interface OpenStoreOptions {
  /** Path to the SQLite file. Use ":memory:" for tests. */
  path: string;
  /**
   * If true, ensure schema exists by running CREATE TABLE IF NOT EXISTS for
   * each table. v0 uses this in lieu of a full drizzle-kit migration loop;
   * once we have versioned migrations this becomes false-by-default and a
   * separate `migrate()` step takes over. Defaults to true.
   */
  ensureSchema?: boolean;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project_name TEXT NOT NULL,
  project_path TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  user_task TEXT NOT NULL,
  frontier_cli TEXT NOT NULL,
  frontier_exit_code INTEGER,
  total_cost_usd REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_name, started_at);

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  turn_index INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  frontier_events TEXT NOT NULL,
  UNIQUE(session_id, turn_index)
);

CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES turns(id),
  task_text TEXT NOT NULL,
  file_set TEXT NOT NULL,
  backend TEXT NOT NULL,
  model_used TEXT NOT NULL,
  status TEXT NOT NULL,
  cost_usd REAL NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  stdout_tail TEXT,
  patch_applied INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_workers_turn ON workers(turn_id);

CREATE TABLE IF NOT EXISTS session_errors (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  source TEXT NOT NULL,
  subtask_id TEXT,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_errors_session ON session_errors(session_id);
`;

export interface SwarmStore {
  readonly db: BunSQLiteDatabase;
  insertSession(row: NewSession): Promise<void>;
  endSession(id: string, endedAt: number, frontierExitCode: number | null, totalCostUsd: number): Promise<void>;
  insertTurn(row: NewTurn): Promise<void>;
  insertWorker(row: NewWorker): Promise<void>;
  finishWorker(
    id: string,
    endedAt: number,
    status: "done" | "failed",
    durationMs: number,
    costUsd: number,
    stdoutTail: string,
    patchApplied: boolean
  ): Promise<void>;
  lockWorkerModel(id: string, modelUsed: string): Promise<void>;
  insertSessionError(row: NewSessionError): Promise<void>;
  getSession(id: string): Promise<Session | null>;
  getTurns(sessionId: string): Promise<Turn[]>;
  getWorkers(sessionId: string): Promise<Worker[]>;
  getSessionErrors(sessionId: string): Promise<SessionError[]>;
  recentSessions(limit: number): Promise<Session[]>;
  close(): void;
}

export function openStore(opts: OpenStoreOptions): SwarmStore {
  const sqlite = new Database(opts.path);
  // WAL + busy_timeout per design directive D7-2.
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  if (opts.ensureSchema !== false) {
    for (const stmt of SCHEMA_SQL.split(";").map((s) => s.trim()).filter((s) => s.length > 0)) {
      sqlite.run(stmt);
    }
  }
  // drizzle 1.0 beta: passing the Database instance directly creates a NEW
  // empty Database; must wrap in { client }.
  const db = drizzle({ client: sqlite });

  return {
    db,
    async insertSession(row) {
      db.insert(sessions).values(row).run();
    },
    async endSession(id, endedAt, frontierExitCode, totalCostUsd) {
      db.update(sessions)
        .set({ endedAt, frontierExitCode, totalCostUsd })
        .where(eq(sessions.id, id))
        .run();
    },
    async insertTurn(row) {
      db.insert(turns).values(row).run();
    },
    async insertWorker(row) {
      db.insert(workers).values(row).run();
    },
    async finishWorker(id, endedAt, status, durationMs, costUsd, stdoutTail, patchApplied) {
      db.update(workers)
        .set({ endedAt, status, durationMs, costUsd, stdoutTail, patchApplied })
        .where(eq(workers.id, id))
        .run();
    },
    async lockWorkerModel(id, modelUsed) {
      db.update(workers)
        .set({ modelUsed })
        .where(eq(workers.id, id))
        .run();
    },
    async insertSessionError(row) {
      db.insert(sessionErrors).values(row).run();
    },
    async getSession(id) {
      const row = db.select().from(sessions).where(eq(sessions.id, id)).get();
      return row ?? null;
    },
    async getTurns(sessionId) {
      return db.select().from(turns).where(eq(turns.sessionId, sessionId)).all();
    },
    async getWorkers(sessionId) {
      const ts = await this.getTurns(sessionId);
      if (ts.length === 0) return [];
      const turnIds = ts.map((t) => t.id);
      return db.select().from(workers).where(inArray(workers.turnId, turnIds)).all();
    },
    async getSessionErrors(sessionId) {
      return db.select().from(sessionErrors).where(eq(sessionErrors.sessionId, sessionId)).all();
    },
    async recentSessions(limit) {
      return db.select().from(sessions).orderBy(desc(sessions.startedAt)).limit(limit).all();
    },
    close() {
      sqlite.close();
    }
  };
}
