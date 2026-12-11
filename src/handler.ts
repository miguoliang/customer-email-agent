import fs from "node:fs/promises";
import path from "node:path";
import { createDemoModel } from "./demo-model.ts";
import { runLoop } from "./loop.ts";
import { createRealModel, selectModelKind } from "./real-model.ts";
import type { AgentModel, LoopResult } from "./types.ts";

export function pickModel(): AgentModel {
  if (process.env.AGENT_MODEL === "openai" || process.env.AGENT_MODEL === "anthropic") {
    return createRealModel(process.env.AGENT_MODEL);
  }
  if (process.env.AGENT_MODEL === "auto") {
    const kind = selectModelKind();
    if (kind === "openai" || kind === "anthropic") return createRealModel(kind);
  }
  return createDemoModel();
}

async function copyDir(from: string, to: string): Promise<void> {
  await fs.mkdir(to, { recursive: true });
  const entries = await fs.readdir(from, { withFileTypes: true });
  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) await copyDir(source, target);
    else await fs.copyFile(source, target);
  }
}

export async function processEmail(root: string, email: string, model: AgentModel = pickModel()): Promise<LoopResult> {
  const workRepo = path.join(root, "work", "checkout");
  const stamp = new Date().toISOString().replaceAll(":", "-");
  const runDir = path.join(root, "runs", stamp);
  await fs.rm(workRepo, { recursive: true, force: true });
  await copyDir(path.join(root, "sample/checkout"), workRepo);
  return runLoop({
    email,
    repoPath: workRepo,
    runDir,
    model,
    maxSteps: 12,
    timeLimitMs: 30_000,
  });
}

export function subjectOf(text: string): string {
  const line = text.split("\n").find((entry) => entry.toLowerCase().startsWith("subject:"));
  return line ? line.slice(line.indexOf(":") + 1).trim().slice(0, 120) : "";
}
