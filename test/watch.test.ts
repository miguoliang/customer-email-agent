import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { authorizationUrl, createPkce, GMAIL_SCOPE } from "../src/oauth.ts";
import { startSettingsServer } from "../src/settings-server.ts";
import {
  emptySettings,
  loadSettings,
  publicSettings,
  saveSettings,
  secretsPath,
  settingsPath,
} from "../src/store.ts";
import { pollOnce } from "../src/watch.ts";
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

test("settings keep secrets out of the public file and out of the public view", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-settings-"));
  const settings = emptySettings();
  settings.watchGmail = true;
  settings.gmail.clientId = "gmail-client";
  settings.gmail.clientSecret = "gmail-secret-value";
  settings.gmail.refreshToken = "gmail-refresh-value";
  settings.gmail.accessToken = "gmail-access-value";
  saveSettings(settings, dir);

  const publicText = await fs.readFile(settingsPath(dir), "utf8");
  const secretText = await fs.readFile(secretsPath(dir), "utf8");
  assert.equal(publicText.includes("gmail-secret-value"), false);
  assert.equal(publicText.includes("gmail-refresh-value"), false);
  assert.equal(publicText.includes("gmail-access-value"), false);
  assert.equal(secretText.includes("gmail-secret-value"), true);
  const mode = (await fs.stat(secretsPath(dir))).mode & 0o777;
  assert.equal(mode, 0o600);

  const view = JSON.stringify(publicSettings(loadSettings(dir)));
  assert.equal(view.includes("gmail-secret-value"), false);
  assert.equal(view.includes("gmail-refresh-value"), false);
  assert.match(view, /"hasClientSecret":true/);
  await fs.rm(dir, { recursive: true, force: true });
});

test("settings page and API do not return saved secrets", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-server-"));
  const settings = emptySettings();
  settings.gmail.clientId = "gmail-client";
  settings.gmail.clientSecret = "gmail-secret-value";
  settings.gmail.refreshToken = "gmail-refresh-value";
  saveSettings(settings, dir);
  const server = await startSettingsServer({ dir, port: 0 });
  try {
    const page = await fetch(server.url);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /邮箱处理设置/);
    assert.equal(html.includes("gmail-secret-value"), false);

    const listed = await fetch(new URL("/api/settings", server.url));
    const body = await listed.text();
    assert.equal(body.includes("gmail-secret-value"), false);
    assert.equal(body.includes("gmail-refresh-value"), false);
    assert.match(body, /gmail-client/);

    const saved = await fetch(new URL("/api/settings", server.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ watchGmail: true }),
    });
    assert.equal(saved.status, 403);
  } finally {
    await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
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
  const settings = emptySettings();
  settings.watchGmail = true;
  settings.gmail.clientId = "gmail-client";
  settings.gmail.clientSecret = "gmail-secret-value";
  settings.gmail.accessToken = "gmail-access-value";
  settings.gmail.accessExpiresAt = Date.now() + 60_000;
  saveSettings(settings, dir);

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
});

test("a new ordinary message is marked important and kept, and clear spam is moved to trash", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-filter-"));
  const settings = emptySettings();
  settings.watchGmail = true;
  settings.trashSpam = true;
  settings.gmail.clientId = "gmail-client";
  settings.gmail.accessToken = "gmail-access-value";
  settings.gmail.accessExpiresAt = Date.now() + 60_000;
  saveSettings(settings, dir);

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
  assert.equal(asked.headline, "重要邮件已处理");
  assert.match(asked.detail, /重要/);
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
  assert.match(spam.detail, /已移到已删除邮件/);
  assert.equal(calls.some((call) => call.method === "POST" && call.url.includes("/messages/spam-1/trash")), true);
  assert.equal(calls.some((call) => call.method === "POST" && call.url.includes("/messages/ask-1/trash")), false);
  const handled = JSON.parse(await fs.readFile(path.join(dir, "handled.json"), "utf8")) as Array<{
    category: string;
    disposition: string;
  }>;
  assert.equal(handled[0]?.category, "spam");
  assert.equal(handled[0]?.disposition, "trashed");
  await fs.rm(dir, { recursive: true, force: true });
});

test("Outlook inbox listing stays on GET requests", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-outlook-"));
  const settings = emptySettings();
  settings.watchOutlook = true;
  settings.outlook.clientId = "outlook-client";
  settings.outlook.accessToken = "outlook-access-value";
  settings.outlook.accessExpiresAt = Date.now() + 60_000;
  saveSettings(settings, dir);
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
});
