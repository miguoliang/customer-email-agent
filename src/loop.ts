import fs from "node:fs/promises";
import path from "node:path";
import { checkAction } from "./policy.ts";
import { executeTool } from "./tools.ts";
import {
  ALLOWED_TOOLS,
  STOP_CONDITIONS,
  type AgentModel,
  type HistoryItem,
  type LoopResult,
  type StepRecord,
  type StopReason,
} from "./types.ts";

export type LoopOptions = {
  email: string;
  repoPath: string;
  runDir: string;
  model: AgentModel;
  maxSteps?: number;
  timeLimitMs?: number;
  now?: () => number;
};

async function writeLog(runDir: string, result: Omit<LoopResult, "runDir">): Promise<void> {
  await fs.mkdir(runDir, { recursive: true });
  const lines = result.steps.map((step) => JSON.stringify(step)).join("\n");
  await fs.writeFile(path.join(runDir, "steps.jsonl"), lines.length > 0 ? `${lines}\n` : "", "utf8");
  await fs.writeFile(
    path.join(runDir, "summary.json"),
    `${JSON.stringify(
      {
        stopReason: result.stopReason,
        replySent: result.replySent,
        testsVerified: result.testsVerified,
        draftReply: result.draftReply,
        steps: result.steps.length,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  if (result.draftReply) {
    await fs.writeFile(path.join(runDir, "draft-reply.txt"), `${result.draftReply}\n`, "utf8");
  }
}

export async function runLoop(options: LoopOptions): Promise<LoopResult> {
  const maxSteps = options.maxSteps ?? 12;
  const timeLimitMs = options.timeLimitMs ?? 30_000;
  const now = options.now ?? Date.now;
  const started = now();
  const steps: StepRecord[] = [];
  const history: HistoryItem[] = [];
  let draftReply: string | null = null;
  let testsVerified = false;
  let edited = false;
  let stopReason: StopReason | null = null;

  const finish = async (reason: StopReason): Promise<LoopResult> => {
    const result = {
      stopReason: reason,
      steps,
      draftReply,
      replySent: false,
      testsVerified,
    };
    await writeLog(options.runDir, result);
    return { ...result, runDir: options.runDir };
  };

  for (let step = 1; step <= maxSteps + 1; step += 1) {
    if (step > maxSteps) {
      steps.push({
        step,
        at: new Date().toISOString(),
        thought: "Step limit reached before the next model turn.",
        action: { tool: "none", args: {} },
        decision: "stopped",
        stopReason: "step_limit",
      });
      return finish("step_limit");
    }
    if (now() - started >= timeLimitMs) {
      steps.push({
        step,
        at: new Date().toISOString(),
        thought: "Time limit reached before the next model turn.",
        action: { tool: "none", args: {} },
        decision: "stopped",
        stopReason: "time_limit",
      });
      return finish("time_limit");
    }

    let turn;
    try {
      turn = await options.model.choose({
        email: options.email,
        repoPath: options.repoPath,
        allowedTools: ALLOWED_TOOLS,
        stopConditions: STOP_CONDITIONS,
        history,
        step,
      });
    } catch (error) {
      steps.push({
        step,
        at: new Date().toISOString(),
        thought: "The model failed to choose an action.",
        action: { tool: "none", args: {} },
        decision: "stopped",
        result: error instanceof Error ? error.message : String(error),
        stopReason: "model_error",
      });
      return finish("model_error");
    }

    if (now() - started >= timeLimitMs) {
      steps.push({
        step,
        at: new Date().toISOString(),
        thought: turn.thought,
        action: turn.action,
        decision: "stopped",
        stopReason: "time_limit",
      });
      return finish("time_limit");
    }

    const policy = checkAction(options.repoPath, turn.action);
    if (!policy.allow) {
      steps.push({
        step,
        at: new Date().toISOString(),
        thought: turn.thought,
        action: turn.action,
        decision: "blocked",
        result: policy.detail,
        stopReason: policy.reason,
      });
      return finish(policy.reason);
    }

    const outcome = await executeTool(
      { repoPath: options.repoPath, draftReply },
      turn.action,
    );
    if (turn.action.tool === "edit_file" && outcome.ok) edited = true;
    if (turn.action.tool === "run_tests" && outcome.testsPassed && edited) testsVerified = true;
    if (turn.action.tool === "run_tests" && outcome.testsPassed === false) testsVerified = false;
    if (outcome.draftReply) draftReply = outcome.draftReply;

    const record: StepRecord = {
      step,
      at: new Date().toISOString(),
      thought: turn.thought,
      action: turn.action,
      decision: "executed",
      result: outcome.output,
    };
    history.push({ action: turn.action, result: outcome.output });

    if (testsVerified && draftReply) {
      record.stopReason = "verified_and_drafted";
      steps.push(record);
      stopReason = "verified_and_drafted";
      return finish(stopReason);
    }

    steps.push(record);
  }

  return finish(stopReason ?? "step_limit");
}
