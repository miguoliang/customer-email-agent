import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDemoModel } from "../src/demo-model.ts";
import { runLoop } from "../src/loop.ts";
import {
  formatGmailMessage,
  formatOutlookMessage,
  readChosenMessage,
  selectedMailbox,
  type FetchLike,
} from "../src/mailbox.ts";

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

test("MAILBOX selects gmail or outlook", () => {
  assert.equal(selectedMailbox({ MAILBOX: "gmail" }), "gmail");
  assert.equal(selectedMailbox({ MAILBOX: "outlook" }), "outlook");
  assert.throws(() => selectedMailbox({ MAILBOX: "sample" }), /gmail or outlook/);
});

test("missing Gmail credentials name the required variables", async () => {
  await assert.rejects(
    () => readChosenMessage({ MAILBOX: "gmail" }, async () => jsonResponse({})),
    /GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN/,
  );
});

test("missing Outlook credentials name the required variables", async () => {
  await assert.rejects(
    () => readChosenMessage({ MAILBOX: "outlook" }, async () => jsonResponse({})),
    /OUTLOOK_CLIENT_ID, OUTLOOK_REFRESH_TOKEN/,
  );
});

test("reads a chosen Gmail message from a fake response", async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET" });
    return jsonResponse({
      id: "gm-1",
      payload: {
        mimeType: "multipart/alternative",
        headers: [
          { name: "From", value: "ada@examplecorp.com" },
          { name: "To", value: "support@examplecorp.com" },
          { name: "Subject", value: "SAVE10 makes the checkout total go up" },
        ],
        parts: [
          {
            mimeType: "text/plain",
            body: { data: encode("Please fix the SAVE10 bug and reply.") },
          },
        ],
      },
    });
  };

  const message = await readChosenMessage(
    { MAILBOX: "gmail", GMAIL_ACCESS_TOKEN: "fake-token", MAIL_MESSAGE_ID: "gm-1" },
    fetchImpl,
  );

  assert.equal(message.provider, "gmail");
  assert.equal(message.id, "gm-1");
  assert.match(message.text, /From: ada@examplecorp.com/);
  assert.match(message.text, /Please fix the SAVE10 bug and reply\./);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, "GET");
  assert.match(calls[0]?.url ?? "", /\/messages\/gm-1\?format=full$/);
  assert.equal(calls.some((call) => call.method !== "GET"), false);
});

test("reads a chosen Outlook message from a fake response", async () => {
  const calls: Array<{ url: string; method: string; prefer?: string }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method ?? "GET", prefer: headers.get("prefer") ?? undefined });
    return jsonResponse({
      id: "ol-1",
      subject: "SAVE10 makes the checkout total go up",
      from: { emailAddress: { address: "ada@examplecorp.com" } },
      toRecipients: [{ emailAddress: { address: "support@examplecorp.com" } }],
      body: { contentType: "text", content: "Please fix the SAVE10 bug and reply." },
    });
  };

  const message = await readChosenMessage(
    { MAILBOX: "outlook", OUTLOOK_ACCESS_TOKEN: "fake-token", OUTLOOK_MESSAGE_ID: "ol-1" },
    fetchImpl,
  );

  assert.equal(message.provider, "outlook");
  assert.equal(message.id, "ol-1");
  assert.match(message.text, /Subject: SAVE10 makes the checkout total go up/);
  assert.match(message.text, /Please fix the SAVE10 bug and reply\./);
  assert.equal(calls[0]?.method, "GET");
  assert.equal(calls[0]?.prefer, 'outlook.body-content-type="text"');
  assert.match(calls[0]?.url ?? "", /\/me\/messages\/ol-1$/);
});

test("lists the newest inbox message when no id is configured", async () => {
  const urls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    urls.push(url);
    if (url.includes("/messages?")) return jsonResponse({ messages: [{ id: "gm-latest" }] });
    return jsonResponse({
      id: "gm-latest",
      payload: {
        headers: [{ name: "Subject", value: "Latest" }],
        mimeType: "text/plain",
        body: { data: encode("Latest body") },
      },
    });
  };
  const message = await readChosenMessage(
    { MAILBOX: "gmail", GMAIL_ACCESS_TOKEN: "fake-token" },
    fetchImpl,
  );
  assert.equal(message.id, "gm-latest");
  assert.match(urls[0] ?? "", /maxResults=1/);
  assert.match(message.text, /Latest body/);
});

test("a mailbox message can run the loop and save a local draft", async () => {
  const email = formatGmailMessage("gm-1", {
    headers: [
      { name: "From", value: "ada.chen@examplecorp.com" },
      { name: "To", value: "support@examplecorp.com" },
      { name: "Subject", value: "SAVE10 makes the checkout total go up" },
    ],
    mimeType: "text/plain",
    body: { data: encode("Please fix this bug and reply to confirm what changed.") },
  });
  const outlook = formatOutlookMessage({
    subject: "SAVE10",
    from: { emailAddress: { address: "ada@examplecorp.com" } },
    body: { content: "Please fix this bug and reply." },
  });
  assert.match(outlook, /Please fix this bug and reply\./);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-agent-mail-"));
  const repoPath = path.join(dir, "checkout");
  await fs.cp(path.join(root, "sample/checkout"), repoPath, { recursive: true });
  const runDir = path.join(dir, "run");
  const result = await runLoop({
    email,
    repoPath,
    runDir,
    model: createDemoModel(),
  });
  assert.equal(result.replySent, false);
  assert.equal(result.stopReason, "verified_and_drafted");
  const draft = await fs.readFile(path.join(runDir, "draft-reply.txt"), "utf8");
  assert.match(draft, /has not been sent/);
});
