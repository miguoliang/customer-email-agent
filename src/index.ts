import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDemoModel } from "./demo-model.ts";
import { loadProjectEnv } from "./env.ts";
import { runLoop } from "./loop.ts";
import { copyDir as copyLocalDir, formatLocalReport, processLocalMailbox } from "./local-box.ts";
import { handleMail } from "./mail-handler.ts";
import { readChosenMessage, summarizeMessage } from "./mailbox.ts";
import { startLogin } from "./oauth.ts";
import { createRealModel, selectModelKind } from "./real-model.ts";
import { runService } from "./service.ts";
import type { AgentModel } from "./types.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
loadProjectEnv(root);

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

function pickModel(): AgentModel {
  // npm run demo stays deterministic unless a real model is explicitly requested.
  if (process.env.AGENT_MODEL === "openai" || process.env.AGENT_MODEL === "anthropic") {
    return createRealModel(process.env.AGENT_MODEL);
  }
  if (process.env.AGENT_MODEL === "auto") {
    const kind = selectModelKind();
    if (kind === "openai" || kind === "anthropic") return createRealModel(kind);
  }
  return createDemoModel();
}

async function runOnEmail(email: string, printDraft: boolean): Promise<void> {
  const workRepo = path.join(root, "work", "checkout");
  const stamp = new Date().toISOString().replaceAll(":", "-");
  const runDir = path.join(root, "runs", stamp);
  await fs.rm(workRepo, { recursive: true, force: true });
  await copyDir(path.join(root, "sample/checkout"), workRepo);

  const model = pickModel();
  console.log(`Model: ${model.name}`);
  console.log(`Repository: ${workRepo}`);
  console.log(`Run log: ${runDir}`);

  const result = await runLoop({
    email,
    repoPath: workRepo,
    runDir,
    model,
    maxSteps: 12,
    timeLimitMs: 30_000,
  });

  for (const step of result.steps) {
    console.log("");
    console.log(`Step ${step.step} [${step.decision}] ${step.action.tool}`);
    console.log(`Thought: ${step.thought}`);
    if (step.action.purpose) console.log(`Purpose: ${step.action.purpose}`);
    console.log(`Args: ${printDraft ? JSON.stringify(step.action.args) : "(hidden)"}`);
    if (step.result) console.log(printDraft ? `Result:\n${step.result}` : "Result: (hidden)");
    if (step.stopReason) console.log(`Stop: ${step.stopReason}`);
  }

  console.log("");
  console.log(`Stopped: ${result.stopReason}`);
  console.log(`Tests verified: ${result.testsVerified}`);
  console.log(`Reply sent: ${result.replySent}`);
  if (printDraft) console.log(`Draft reply:\n${result.draftReply ?? "(none)"}`);
  else console.log(`Draft saved: ${result.draftReply ? path.join(runDir, "draft-reply.txt") : "(none)"}`);
  console.log(`Recorded steps: ${path.join(runDir, "steps.jsonl")}`);

  if (result.stopReason !== "verified_and_drafted" || result.replySent) {
    process.exitCode = 1;
  }
}

async function demo(): Promise<void> {
  const email = await fs.readFile(path.join(root, "sample/email.txt"), "utf8");
  await runOnEmail(email, true);
}

async function mail(): Promise<void> {
  try {
    const message = await readChosenMessage();
    console.log(`Read ${summarizeMessage(message)}`);
    const handled = await handleMail(root, message.text);
    console.log(`Category: ${handled.category}`);
    console.log(`Importance: ${handled.importance}`);
    console.log(`Suggestion: ${handled.suggestion}`);
    console.log(`Summary: ${handled.summary}`);
    console.log(`Action: ${handled.action}`);
    console.log(`Reply sent: ${handled.replySent}`);
    console.log(`Note: ${handled.notePath}`);
    if (handled.draftReply) console.log(`Draft saved: ${path.join(handled.runDir, "draft-reply.txt")}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Mailbox read failed.");
    process.exitCode = 1;
  }
}

async function processLocal(): Promise<void> {
  const given = process.argv[3];
  const boxDir = given ? path.resolve(given) : path.join(root, "work", "local-mailbox");
  if (!given) {
    await fs.rm(boxDir, { recursive: true, force: true });
    await copyLocalDir(path.join(root, "sample", "mailbox"), boxDir);
  }
  const handled = await processLocalMailbox(root, boxDir, true);
  process.stdout.write(formatLocalReport(handled));
  console.log(`邮箱目录: ${boxDir}`);
  console.log(`报告: ${path.join(boxDir, "report.txt")}`);
}

async function watchLocal(): Promise<void> {
  const given = process.argv[3] && process.argv[3] !== "--local" ? process.argv[3] : process.argv[4];
  const boxDir = given ? path.resolve(given) : path.join(root, "work", "local-mailbox");
  await fs.mkdir(path.join(boxDir, "inbox"), { recursive: true });
  console.log(`正在监视本地邮箱: ${boxDir}`);
  console.log("把邮件文本放进 inbox。重要邮件会排在前面并给出建议。明确的垃圾邮件会移到 trash。邮件不会发出。");
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const handled = await processLocalMailbox(root, boxDir, true);
      if (handled.length > 0) process.stdout.write(formatLocalReport(handled));
    } catch (error) {
      console.error(error instanceof Error ? error.message : "本地邮箱处理失败。");
    } finally {
      busy = false;
    }
  };
  await tick();
  const timer = setInterval(() => {
    void tick();
  }, 2000);
  const stop = () => {
    clearInterval(timer);
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

const command = process.argv[2] ?? "demo";
if (command === "demo") {
  await demo();
} else if (command === "mail") {
  await mail();
} else if (command === "process") {
  await processLocal();
} else if (command === "watch") {
  if (process.argv[3] === "--local" || process.env.LOCAL_MAILBOX === "1") {
    await watchLocal();
  } else {
    await runService();
  }
} else if (command === "login") {
  const provider = process.argv[3] === "gmail" ? "gmail" : process.argv[3] === "outlook" || process.argv[3] === "hotmail" || !process.argv[3] ? "outlook" : null;
  if (!provider) {
    console.error("Usage: npm run login -- outlook");
    process.exitCode = 1;
  } else {
    try {
      const started = await startLogin(provider);
      await started.finished;
      console.log(provider === "gmail" ? "Gmail 登录已完成，令牌已写入 .env。" : "Outlook 登录已完成，令牌已写入 .env。");
    } catch (error) {
      console.error(error instanceof Error ? error.message : "登录没有完成。");
      process.exitCode = 1;
    }
  }
} else {
  console.error("Usage: npm run demo | npm run mail | npm run process | npm run watch | npm run login");
  process.exitCode = 1;
}
