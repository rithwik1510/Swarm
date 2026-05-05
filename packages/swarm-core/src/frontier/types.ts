export type Complexity = "easy" | "medium" | "hard" | "extra-hard";

export interface Subtask {
  id: string;
  desc: string;
  complexity: Complexity;
  fileSet: string[];
  dependsOn: string[];
}

export interface RepoContext {
  rootPath: string;
  tree: string;
  hints?: Record<string, string>;
}

export interface Patch {
  patchPath: string;
  filesChanged: string[];
  costUsd?: number;
}

export type FrontierEvent =
  | { type: "text"; chunk: string }
  | { type: "tool_call"; name: string; argsPreview: string }
  | { type: "turn_end" };

export type FrontierExecEvent =
  | { type: "model_locked"; cli: string; model: string }
  | { type: "progress"; chunk: string };
