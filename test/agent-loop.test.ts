import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDemoModel } from "../src/demo-model.ts";
import { runLoop } from "../src/loop.ts";
import { checkAction } from "../src/policy.ts";
import type { AgentModel, ModelTurn } from "../src/types.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

async function freshRepo(): Promise<{ repoPath: string; runDir: string; email: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-agent-"));
  const repoPath = path.join(dir, "checkout");
  await copyDir(path.join(root, "sample/checkout"), repoPath);
  const email = await fs.readFile(path.join(root, "sample/email.txt"), "utf8");
  return { repoPath, runDir: path.join(dir, "run"), email };
}

function scripted(turns: ModelTurn[]): AgentModel {
  let index = 0;
  return {
    name: "scripted",
    async choose() {
      const turn = turns[index] ?? turns[turns.length - 1];
      index += 1;
      if (!turn) throw new Error("No scripted turn.");
      return turn;
    },
  };
}

test("demo model fixes the coupon bug, drafts a reply, and does not send it", async () => {
  const { repoPath, runDir, email } = await freshRepo();
  const result = await runLoop({
    email,
    repoPath,
    runDir,
    model: createDemoModel(),
  });

  assert.equal(result.stopReason, "verified_and_drafted");
  assert.equal(result.testsVerified, true);
  assert.equal(result.replySent, false);
  assert.match(result.draftReply ?? "", /SAVE10/);
  assert.equal(result.steps.length, 6);
  assert.deepEqual(
    result.steps.map((step) => step.action.tool),
    ["search_code", "read_file", "run_tests", "edit_file", "run_tests", "draft_reply"],
  );

  const fixed = await fs.readFile(path.join(repoPath, "src/coupon.js"), "utf8");
  assert.match(fixed, /subtotal - Math\.round/);
  const original = await fs.readFile(path.join(root, "sample/checkout/src/coupon.js"), "utf8");
  assert.match(original, /subtotal \+ Math\.round/);

  const log = await fs.readFile(path.join(runDir, "steps.jsonl"), "utf8");
  assert.equal(log.trim().split("\n").length, 6);
  const draft = await fs.readFile(path.join(runDir, "draft-reply.txt"), "utf8");
  assert.match(draft, /has not been sent/);
});

test("sending a reply stops because permission is missing", async () => {
  const { repoPath, runDir, email } = await freshRepo();
  const result = await runLoop({
    email,
    repoPath,
    runDir,
    model: scripted([
      {
        thought: "Send the reply now.",
        action: { tool: "send_reply", args: { body: "Done" }, purpose: "Reply to the customer." },
      },
    ]),
  });
  assert.equal(result.stopReason, "permission_missing");
  assert.equal(result.replySent, false);
  assert.equal(result.steps[0]?.decision, "blocked");
});

test("editing stored order data stops because data would change", async () => {
  const { repoPath, runDir, email } = await freshRepo();
  const before = await fs.readFile(path.join(repoPath, "data/orders.json"), "utf8");
  const result = await runLoop({
    email,
    repoPath,
    runDir,
    model: scripted([
      {
        thought: "Change the stored order total.",
        action: {
          tool: "edit_file",
          args: { path: "data/orders.json", oldText: "100", newText: "90" },
          purpose: "Update the stored order total.",
        },
      },
    ]),
  });
  assert.equal(result.stopReason, "data_would_change");
  const after = await fs.readFile(path.join(repoPath, "data/orders.json"), "utf8");
  assert.equal(after, before);
});

test("a refund request stops because it is outside the email", async () => {
  const { repoPath, runDir, email } = await freshRepo();
  const result = await runLoop({
    email,
    repoPath,
    runDir,
    model: scripted([
      {
        thought: "Refund the customer.",
        action: {
          tool: "edit_file",
          args: { path: "src/coupon.js", oldText: "SAVE10", newText: "SAVE10" },
          purpose: "Refund the customer and change the account balance.",
        },
      },
    ]),
  });
  assert.equal(result.stopReason, "outside_email");
});

test("a path outside the repository stops because permission is missing", async () => {
  const { repoPath, runDir, email } = await freshRepo();
  const result = await runLoop({
    email,
    repoPath,
    runDir,
    model: scripted([
      {
        thought: "Read a file outside the repo.",
        action: { tool: "read_file", args: { path: "../secret.txt" }, purpose: "Inspect the bug." },
      },
    ]),
  });
  assert.equal(result.stopReason, "permission_missing");
});

test("a model that never finishes stops at the step limit", async () => {
  const { repoPath, runDir, email } = await freshRepo();
  const result = await runLoop({
    email,
    repoPath,
    runDir,
    maxSteps: 2,
    model: scripted([
      {
        thought: "Keep reading.",
        action: { tool: "read_file", args: { path: "src/coupon.js" }, purpose: "Inspect the reported bug." },
      },
    ]),
  });
  assert.equal(result.stopReason, "step_limit");
  assert.equal(result.steps.filter((step) => step.decision === "executed").length, 2);
});

test("the loop stops when the time limit is hit", async () => {
  const { repoPath, runDir, email } = await freshRepo();
  let clock = 0;
  const result = await runLoop({
    email,
    repoPath,
    runDir,
    timeLimitMs: 5,
    now: () => clock,
    model: {
      name: "slow",
      async choose() {
        clock += 10;
        return {
          thought: "Read the coupon source.",
          action: { tool: "read_file", args: { path: "src/coupon.js" }, purpose: "Inspect the reported bug." },
        };
      },
    },
  });
  assert.equal(result.stopReason, "time_limit");
  assert.equal(result.steps[0]?.decision, "stopped");
});

test("policy allows a source edit that fixes the reported bug", () => {
  const decision = checkAction("/tmp/checkout", {
    tool: "edit_file",
    args: { path: "src/coupon.js", oldText: "a", newText: "b" },
    purpose: "Fix the reported SAVE10 bug.",
  });
  assert.equal(decision.allow, true);
});
