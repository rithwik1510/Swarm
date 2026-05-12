import { sqliteTable, text, integer, real, index, unique } from "drizzle-orm/sqlite-core";

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    projectName: text("project_name").notNull(),
    projectPath: text("project_path").notNull(),
    startedAt: integer("started_at").notNull(),
    endedAt: integer("ended_at"),
    userTask: text("user_task").notNull(),
    frontierCli: text("frontier_cli").notNull(),
    frontierExitCode: integer("frontier_exit_code"),
    totalCostUsd: real("total_cost_usd").notNull().default(0)
  },
  (t) => ({
    byProject: index("idx_sessions_project").on(t.projectName, t.startedAt)
  })
);

export const turns = sqliteTable(
  "turns",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id),
    turnIndex: integer("turn_index").notNull(),
    startedAt: integer("started_at").notNull(),
    frontierEvents: text("frontier_events").notNull()
  },
  (t) => ({
    uniqTurn: unique().on(t.sessionId, t.turnIndex)
  })
);

export const workers = sqliteTable(
  "workers",
  {
    id: text("id").primaryKey(),
    turnId: text("turn_id")
      .notNull()
      .references(() => turns.id),
    taskText: text("task_text").notNull(),
    fileSet: text("file_set").notNull(),
    backend: text("backend").notNull(),
    modelUsed: text("model_used").notNull(),
    status: text("status").notNull(),
    costUsd: real("cost_usd").notNull().default(0),
    durationMs: integer("duration_ms"),
    stdoutTail: text("stdout_tail"),
    patchApplied: integer("patch_applied", { mode: "boolean" }).notNull().default(false),
    startedAt: integer("started_at").notNull(),
    endedAt: integer("ended_at")
  },
  (t) => ({
    byTurn: index("idx_workers_turn").on(t.turnId)
  })
);

/** Errors recorded during a session. v0 captures only frontier-executor
 *  failures (the worker-failed path already populates `workers.status`
 *  and `workers.stdout_tail`). Lets post-mortems answer "WHY did session X
 *  end with only 2/6 subtasks completed?" without re-running. */
export const sessionErrors = sqliteTable(
  "session_errors",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id),
    source: text("source").notNull(),       // e.g. "frontier_executor"
    subtaskId: text("subtask_id"),
    message: text("message").notNull(),
    createdAt: integer("created_at").notNull()
  },
  (t) => ({
    bySession: index("idx_session_errors_session").on(t.sessionId)
  })
);

export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type Turn = typeof turns.$inferSelect;
export type NewTurn = typeof turns.$inferInsert;
export type Worker = typeof workers.$inferSelect;
export type NewWorker = typeof workers.$inferInsert;
export type SessionError = typeof sessionErrors.$inferSelect;
export type NewSessionError = typeof sessionErrors.$inferInsert;
