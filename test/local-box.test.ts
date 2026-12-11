import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { copyDir, processLocalMailbox } from "../src/local-box.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("local mailbox marks important mail, keeps ordinary mail, and moves spam to trash", async () => {
  const box = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-local-"));
  await copyDir(path.join(root, "sample", "mailbox"), box);
  const handled = await processLocalMailbox(root, box, true);
  assert.equal(handled.length, 5);
  assert.equal(handled.every((item) => item.replySent === false), true);

  const question = handled.find((item) => item.file === "01-question.txt");
  assert.equal(question?.importance, "important");
  assert.equal(question?.disposition, "kept");
  assert.match(question?.suggestion ?? "", /确认草稿/);
  assert.equal(Boolean(question?.draftPath), true);
  const draft = await fs.readFile(question?.draftPath ?? "", "utf8");
  assert.match(draft, /尚未发送/);

  const urgent = handled.find((item) => item.file === "05-urgent.txt");
  assert.equal(urgent?.importance, "important");
  assert.equal(urgent?.disposition, "kept");

  const spam = handled.find((item) => item.file === "03-spam.txt");
  assert.equal(spam?.category, "spam");
  assert.equal(spam?.disposition, "trashed");

  const inbox = await fs.readdir(path.join(box, "inbox"));
  assert.deepEqual(inbox, []);
  const trash = await fs.readdir(path.join(box, "trash"));
  assert.deepEqual(trash, ["03-spam.txt"]);
  const processed = (await fs.readdir(path.join(box, "processed"))).sort();
  assert.deepEqual(processed, ["01-question.txt", "02-newsletter.txt", "04-receipt.txt", "05-urgent.txt"]);

  const report = await fs.readFile(path.join(box, "report.txt"), "utf8");
  assert.match(report, /重要邮件/);
  assert.match(report, /明天的时间/);
  assert.match(report, /已移到垃圾箱/);
  assert.equal(report.includes("尚未发送") || report.includes("草稿"), true);

  const again = await processLocalMailbox(root, box, true);
  assert.equal(again.length, 0);
  await fs.rm(box, { recursive: true, force: true });
});
