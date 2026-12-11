import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { authorizationUrl, createPkce, GMAIL_SCOPE } from "../src/oauth.ts";
import { emptySettings, loadSettings, resetRuntimeTokens } from "../src/store.ts";
import { formatHandledStatus, pollOnce } from "../src/watch.ts";
import type { FetchLike } from "../src/mailbox.ts";
import { processEmail } from "../src/handler.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function encode(text: string): string {
  return Buffer.from(text, "utf8").toString("base64url");
}

const ENV_KEYS = [
  "MAILBOX",
  "WATCH_GMAIL",
  "WATCH_OUTLOOK",
  "TRASH_SPAM",
  "POLL_SECONDS",
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "GMAIL_ACCESS_TOKEN",
  "OUTLOOK_CLIENT_ID",
  "OUTLOOK_CLIENT_SECRET",
  "OUTLOOK_REFRESH_TOKEN",
  "OUTLOOK_ACCESS_TOKEN",
  "OUTLOOK_TENANT_ID",
  "CUSTOMER_EMAIL_AGENT_ENV",
] as const;

function withEnv(values: Record<string, string>, run: () => Promise<void> | void): Promise<void> {
  const previous: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) previous[key] = process.env[key];
  for (const key of ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  resetRuntimeTokens();
  return Promise.resolve()
    .then(run)
    .finally(() => {
      for (const key of ENV_KEYS) {
        const value = previous[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      resetRuntimeTokens();
    });
}

test("mailbox settings are read from the environment", async () => {
  await withEnv(
    {
      MAILBOX: "outlook",
      OUTLOOK_CLIENT_ID: "outlook-client",
      OUTLOOK_CLIENT_SECRET: "outlook-secret-value",
      OUTLOOK_REFRESH_TOKEN: "outlook-refresh-value",
      OUTLOOK_ACCESS_TOKEN: "outlook-access-value",
      OUTLOOK_TENANT_ID: "consumers",
      TRASH_SPAM: "0",
      POLL_SECONDS: "15",
    },
    () => {
      const settings = loadSettings();
      assert.equal(settings.watchOutlook, true);
      assert.equal(settings.watchGmail, false);
      assert.equal(settings.trashSpam, false);
      assert.equal(settings.pollSeconds, 15);
      assert.equal(settings.outlook.clientId, "outlook-client");
      assert.equal(settings.outlook.tenantId, "consumers");
      assert.equal(settings.outlook.clientSecret, "outlook-secret-value");
      assert.equal(settings.outlook.refreshToken, "outlook-refresh-value");
    },
  );
});

test("a low priority result is written as plain sentences", () => {
  const shown = formatHandledStatus({
    subject: "看看你现在能做些什么",
    importance: "low",
    category: "notice",
    summary: "通知类邮件：看看你现在能做些什么。",
    suggestion: "可快速浏览了解新功能；若不感兴趣可直接归档，无需回复。",
    draftPath: "",
    disposition: "kept",
  });
  assert.equal(shown.headline, "看完了一封不太要紧的邮件");
  assert.match(shown.detail, /主题：看看你现在能做些什么/);
  assert.match(shown.detail, /这封不太要紧，可以稍后看。/);
  assert.match(shown.detail, /类型：通知，一般不用回复。/);
  assert.match(shown.detail, /建议：可快速浏览了解新功能/);
  assert.match(shown.detail, /这封还在收件箱里，没有删除。/);
  assert.match(shown.detail, /没有发出任何邮件。/);
  assert.equal(shown.detail.includes("较低"), false);
});

test("Gmail login URL asks for modify access and uses PKCE", () => {
  const settings = emptySettings();
  settings.gmail.clientId = "gmail-client";
  const pkce = createPkce();
  assert.equal(pkce.verifier.length >= 43, true);
  const url = new URL(authorizationUrl("gmail", settings, "http://127.0.0.1:9", "state-1", pkce.challenge));
  assert.equal(url.searchParams.get("scope"), GMAIL_SCOPE);
  assert.match(GMAIL_SCOPE, /gmail\.modify/);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.href.includes("gmail-secret"), false);
});

test("the first inbox check remembers existing mail, and a later message is drafted locally", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-watch-"));
  await withEnv(
    {
      MAILBOX: "gmail",
      GMAIL_CLIENT_ID: "gmail-client",
      GMAIL_CLIENT_SECRET: "gmail-secret-value",
      GMAIL_ACCESS_TOKEN: "gmail-access-value",
      CUSTOMER_EMAIL_AGENT_ENV: path.join(dir, ".env"),
    },
    async () => {

  let ids = ["old-1"];
  const methods: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    methods.push(init?.method ?? "GET");
    if (url.includes("/messages?")) {
      if (url.includes("UNREAD")) return jsonResponse({ messages: [] });
      return jsonResponse({ messages: ids.map((id) => ({ id })) });
    }
    const id = decodeURIComponent(url.split("/messages/")[1]?.split("?")[0] ?? "");
    return jsonResponse({
      id,
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "From", value: "ada.chen@examplecorp.com" },
          { name: "To", value: "support@examplecorp.com" },
          { name: "Subject", value: "SAVE10 makes the checkout total go up" },
        ],
        body: { data: encode("Please fix this bug and reply to confirm what changed.") },
      },
    });
  };

  const first = await pollOnce({ root, dir, fetchImpl, settingsUrl: "http://127.0.0.1:47821/" });
  assert.equal(first.notice, "idle");
  assert.equal(methods.every((method) => method === "GET"), true);

  ids = ["new-1", "old-1"];
  const second = await pollOnce({
    root,
    dir,
    fetchImpl,
    settingsUrl: "http://127.0.0.1:47821/",
    process: (email) => processEmail(root, email),
  });
  assert.equal(second.notice, "done");
  assert.equal(second.stopReason, "verified_and_drafted");
  assert.match(second.subject, /SAVE10/);
  assert.equal(second.draftPath.endsWith("draft-reply.txt"), true);
  const draft = await fs.readFile(second.draftPath, "utf8");
  assert.match(draft, /has not been sent/);
  assert.equal(methods.every((method) => method === "GET"), true);
  const statusText = await fs.readFile(path.join(dir, "status.json"), "utf8");
  assert.equal(statusText.includes("gmail-access-value"), false);
  assert.equal(statusText.includes("Please fix this bug"), false);
  await fs.rm(dir, { recursive: true, force: true });
    },
  );
});

test("a new ordinary message is marked important and kept, and clear spam is moved to trash", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-filter-"));
  await withEnv(
    {
      MAILBOX: "gmail",
      TRASH_SPAM: "1",
      GMAIL_CLIENT_ID: "gmail-client",
      GMAIL_ACCESS_TOKEN: "gmail-access-value",
      CUSTOMER_EMAIL_AGENT_ENV: path.join(dir, ".env"),
    },
    async () => {

  let ids = ["old-1"];
  const calls: Array<{ url: string; method: string }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/trash")) return jsonResponse({ id: "spam-1" });
    if (url.includes("/messages?")) {
      if (url.includes("UNREAD")) return jsonResponse({ messages: [] });
      return jsonResponse({ messages: ids.map((id) => ({ id })) });
    }
    const id = decodeURIComponent(url.split("/messages/")[1]?.split("?")[0] ?? "");
    if (id === "ask-1") {
      return jsonResponse({
        id,
        payload: {
          mimeType: "text/plain",
          headers: [
            { name: "From", value: "li@example.com" },
            { name: "To", value: "miguoliang@hotmail.com" },
            { name: "Subject", value: "明天的时间" },
          ],
          body: { data: encode("请问明天下午三点是否方便通话？请回复。") },
        },
      });
    }
    return jsonResponse({
      id,
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "From", value: "winner@example.com" },
          { name: "Subject", value: "You have won" },
        ],
        body: { data: encode("Claim your prize now.") },
      },
    });
  };

  await pollOnce({ root, dir, fetchImpl });
  ids = ["ask-1", "old-1"];
  const asked = await pollOnce({ root, dir, fetchImpl });
  assert.equal(asked.notice, "done");
  assert.equal(asked.headline, "看完了一封比较重要的邮件");
  assert.match(asked.detail, /这封比较重要，建议先看。/);
  assert.match(asked.detail, /主题：明天的时间/);
  assert.match(asked.detail, /没有发出任何邮件。/);
  const kept = JSON.parse(await fs.readFile(path.join(dir, "handled.json"), "utf8")) as Array<{
    importance: string;
    disposition: string;
    suggestion: string;
  }>;
  assert.equal(kept[0]?.importance, "important");
  assert.equal(kept[0]?.disposition, "kept");
  assert.match(kept[0]?.suggestion ?? "", /确认草稿/);

  ids = ["spam-1", "ask-1", "old-1"];
  const spam = await pollOnce({ root, dir, fetchImpl });
  assert.equal(spam.notice, "done");
  assert.match(spam.detail, /这封已移到已删除邮件，可以从那里恢复。/);
  assert.match(spam.detail, /这封不太要紧，可以稍后看。/);
  assert.equal(calls.some((call) => call.method === "POST" && call.url.includes("/messages/spam-1/trash")), true);
  assert.equal(calls.some((call) => call.method === "POST" && call.url.includes("/messages/ask-1/trash")), false);
  const handled = JSON.parse(await fs.readFile(path.join(dir, "handled.json"), "utf8")) as Array<{
    category: string;
    disposition: string;
  }>;
  assert.equal(handled[0]?.category, "spam");
  assert.equal(handled[0]?.disposition, "trashed");
  await fs.rm(dir, { recursive: true, force: true });
    },
  );
});

test("Outlook inbox listing stays on GET requests", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-outlook-"));
  await withEnv(
    {
      MAILBOX: "outlook",
      OUTLOOK_CLIENT_ID: "outlook-client",
      OUTLOOK_ACCESS_TOKEN: "outlook-access-value",
      CUSTOMER_EMAIL_AGENT_ENV: path.join(dir, ".env"),
    },
    async () => {
  const methods: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    methods.push(init?.method ?? "GET");
    assert.match(url, /graph\.microsoft\.com/);
    if (url.includes("isRead")) return jsonResponse({ value: [] });
    return jsonResponse({ value: [{ id: "ol-old", subject: "Already here" }] });
  };
  const status = await pollOnce({ root, dir, fetchImpl });
  assert.equal(status.notice, "idle");
  assert.deepEqual(methods, ["GET", "GET"]);
  await fs.rm(dir, { recursive: true, force: true });
    },
  );
});
