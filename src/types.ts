export const ALLOWED_TOOLS = [
  "read_file",
  "search_code",
  "edit_file",
  "run_tests",
  "draft_reply",
] as const;

export type AllowedTool = (typeof ALLOWED_TOOLS)[number];

export type Action = {
  tool: string;
  args: Record<string, unknown>;
  purpose?: string;
};

export type ModelTurn = {
  thought: string;
  action: Action;
};

export type HistoryItem = {
  action: Action;
  result: string;
};

export type ModelInput = {
  email: string;
  repoPath: string;
  allowedTools: readonly string[];
  stopConditions: readonly string[];
  history: HistoryItem[];
  step: number;
};

export interface AgentModel {
  name: string;
  choose(input: ModelInput): Promise<ModelTurn>;
}

export type StopReason =
  | "verified_and_drafted"
  | "step_limit"
  | "time_limit"
  | "permission_missing"
  | "data_would_change"
  | "outside_email"
  | "model_error";

export type StepRecord = {
  step: number;
  at: string;
  thought: string;
  action: Action;
  decision: "executed" | "blocked" | "stopped";
  result?: string;
  stopReason?: StopReason;
};

export type LoopResult = {
  stopReason: StopReason;
  steps: StepRecord[];
  draftReply: string | null;
  replySent: boolean;
  testsVerified: boolean;
  runDir: string;
};

export const STOP_CONDITIONS = [
  "Stop when the fix is verified by tests and a reply is drafted.",
  "Stop when the step limit or the time limit is hit.",
  "Stop when a required permission is missing.",
  "Stop when an action would change stored data.",
  "Stop when the requested action is outside the email.",
  "Never send the reply. Leave the draft for a person to confirm.",
] as const;
