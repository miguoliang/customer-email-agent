import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { handleMail, handleWithRules, looksLikeBugFix, looksLikeSpam } from "../src/mail-handler.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("a message that asks a question gets an unsent draft", async () => {
  const email = [
    "From: li@example.com",
    "To: miguoliang@hotmail.com",
    "Subject: 明天的时间",
    "",
    "请问明天下午三点是否方便通话？请回复。",
  ].join("\n");
  const handled = await handleMail(root, email, null);
  assert.equal(handled.category, "reply");
  assert.equal(handled.importance, "important");
  assert.match(handled.suggestion, /确认草稿/);
  assert.equal(handled.replySent, false);
  assert.equal(handled.stopReason, "handled");
  assert.match(handled.draftReply ?? "", /尚未发送/);
  const draft = await fs.readFile(path.join(handled.runDir, "draft-reply.txt"), "utf8");
  assert.match(draft, /尚未发送/);
  const note = await fs.readFile(handled.notePath, "utf8");
  assert.match(note, /Reply sent: false/);
});

test("a no-reply notice is summarized without a draft", () => {
  const handled = handleWithRules(
    [
      "From: noreply@example.com",
      "Subject: Your weekly newsletter",
      "",
      "Here is this week's update. Unsubscribe any time.",
    ].join("\n"),
  );
  assert.equal(handled.category, "notice");
  assert.equal(handled.draftReply, null);
});

test("clear spam is marked low and suggested for trash", () => {
  const email = [
    "From: winner@example.com",
    "Subject: You have won",
    "",
    "Claim your prize now.",
  ].join("\n");
  assert.equal(looksLikeSpam(email), true);
  const handled = handleWithRules(email);
  assert.equal(handled.category, "spam");
  assert.equal(handled.importance, "low");
  assert.match(handled.suggestion, /已删除邮件/);
  assert.equal(handled.draftReply, null);
});

test("a newsletter is not treated as spam", () => {
  assert.equal(
    looksLikeSpam("From: news@example.com\nSubject: Weekly newsletter\n\nUnsubscribe any time."),
    false,
  );
});

test("a bug-fix request is recognized", () => {
  assert.equal(looksLikeBugFix("Please fix this bug and reply to confirm what changed."), true);
  assert.equal(looksLikeBugFix("请问明天下午是否方便？"), false);
});

test("a model answer is used when it returns handling JSON", async () => {
  const handled = await handleMail(
    root,
    "From: ada@example.com\nSubject: Hello\n\nCan you reply with the meeting time?",
    async () =>
      JSON.stringify({
        category: "reply",
        summary: "Asks for the meeting time.",
        action: "Draft saved for confirmation.",
        draft: "The meeting time is in your previous note. This draft has not been sent.",
      }),
  );
  assert.equal(handled.summary, "Asks for the meeting time.");
  assert.match(handled.draftReply ?? "", /has not been sent/);
  assert.equal(handled.replySent, false);
});
