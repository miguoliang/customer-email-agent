import path from "node:path";
import { formatGmailMessage, formatOutlookMessage, type FetchLike } from "./mailbox.ts";
import { subjectOf } from "./handler.ts";
import { handleMail } from "./mail-handler.ts";
import { accessTokenFor } from "./oauth.ts";
import {
  idleStatus,
  loadSeen,
  loadSettings,
  saveHandled,
  providerReady,
  saveSeen,
  statusPath,
  supportDir,
  writeStatus,
  type PanelStatus,
  type ProviderName,
} from "./store.ts";
import type { AgentModel } from "./types.ts";

export type MailProcessResult = {
  stopReason: string;
  draftReply: string | null;
  runDir: string;
  category?: string;
  importance?: string;
  suggestion?: string;
  summary?: string;
  action?: string;
  notePath?: string;
};

export async function trashMessage(
  provider: ProviderName,
  id: string,
  token: string,
  fetchImpl: FetchLike,
): Promise<void> {
  if (provider === "gmail") {
    const response = await fetchImpl(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}/trash`,
      { method: "POST", headers: { authorization: `Bearer ${token}` } },
    );
    if (!response.ok) throw new Error(`Gmail trash failed with status ${response.status}.`);
    return;
  }
  const response = await fetchImpl(
    `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(id)}/move`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ destinationId: "deleteditems" }),
    },
  );
  if (!response.ok) throw new Error(`Outlook move failed with status ${response.status}.`);
}

export type InboxItem = {
  provider: ProviderName;
  id: string;
  subject: string;
  text: string;
};

type GmailPart = {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: { data?: string };
  parts?: GmailPart[];
};

async function readJson(response: Response, label: string): Promise<unknown> {
  if (!response.ok) throw new Error(`${label} failed with status ${response.status}.`);
  return response.json();
}

export async function listInbox(
  provider: ProviderName,
  token: string,
  fetchImpl: FetchLike,
): Promise<Array<{ id: string; subject: string }>> {
  if (provider === "gmail") {
    const listed = (await readJson(
      await fetchImpl(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=20&labelIds=INBOX",
        { method: "GET", headers: { authorization: `Bearer ${token}` } },
      ),
      "Gmail list",
    )) as { messages?: Array<{ id?: string }> };
    return (listed.messages ?? [])
      .filter((item) => item.id)
      .map((item) => ({ id: item.id ?? "", subject: "" }));
  }
  const listed = (await readJson(
    await fetchImpl(
      "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$top=20&$orderby=receivedDateTime%20desc&$select=id,subject",
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          prefer: 'outlook.body-content-type="text"',
        },
      },
    ),
    "Outlook list",
  )) as { value?: Array<{ id?: string; subject?: string }> };
  return (listed.value ?? [])
    .filter((item) => item.id)
    .map((item) => ({ id: item.id ?? "", subject: item.subject ?? "" }));
}

export async function listUnread(
  provider: ProviderName,
  token: string,
  fetchImpl: FetchLike,
): Promise<Array<{ id: string; subject: string }>> {
  if (provider === "gmail") {
    const listed = (await readJson(
      await fetchImpl(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=20&labelIds=INBOX&labelIds=UNREAD",
        { method: "GET", headers: { authorization: `Bearer ${token}` } },
      ),
      "Gmail unread list",
    )) as { messages?: Array<{ id?: string }> };
    return (listed.messages ?? [])
      .filter((item) => item.id)
      .map((item) => ({ id: item.id ?? "", subject: "" }));
  }
  const listed = (await readJson(
    await fetchImpl(
      "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$top=20&$filter=isRead%20eq%20false&$select=id,subject",
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          prefer: 'outlook.body-content-type="text"',
        },
      },
    ),
    "Outlook unread list",
  )) as { value?: Array<{ id?: string; subject?: string }> };
  return (listed.value ?? [])
    .filter((item) => item.id)
    .map((item) => ({ id: item.id ?? "", subject: item.subject ?? "" }));
}

export async function readInboxMessage(
  provider: ProviderName,
  id: string,
  token: string,
  fetchImpl: FetchLike,
): Promise<InboxItem> {
  if (provider === "gmail") {
    const message = (await readJson(
      await fetchImpl(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`,
        { method: "GET", headers: { authorization: `Bearer ${token}` } },
      ),
      "Gmail read",
    )) as { id?: string; payload?: GmailPart };
    const text = formatGmailMessage(message.id ?? id, message.payload);
    return { provider, id: message.id ?? id, subject: subjectOf(text), text };
  }
  const message = (await readJson(
    await fetchImpl(`https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(id)}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        prefer: 'outlook.body-content-type="text"',
      },
    }),
    "Outlook read",
  )) as {
    id?: string;
    subject?: string;
    from?: { emailAddress?: { address?: string; name?: string } };
    toRecipients?: Array<{ emailAddress?: { address?: string } }>;
    body?: { content?: string; contentType?: string };
  };
  const text = formatOutlookMessage(message);
  return { provider, id: message.id ?? id, subject: message.subject ?? subjectOf(text), text };
}

function remember(ids: string[], id: string): string[] {
  const next = ids.includes(id) ? ids : [...ids, id];
  return next.slice(-400);
}

export async function pollOnce(options: {
  root: string;
  dir?: string;
  fetchImpl?: FetchLike;
  settingsUrl?: string;
  process?: (email: string) => Promise<MailProcessResult>;
  model?: AgentModel;
}): Promise<PanelStatus> {
  const dir = options.dir ?? supportDir();
  const fetchImpl = options.fetchImpl ?? fetch;
  const settings = loadSettings(dir);
  const settingsUrl = options.settingsUrl ?? "";
  const seen = loadSeen(dir);
  const watched: ProviderName[] = [];
  if (settings.watchGmail) watched.push("gmail");
  if (settings.watchOutlook) watched.push("outlook");

  if (watched.length === 0) {
    const status = idleStatus(settingsUrl);
    status.headline = "还没有选择要监视的邮箱";
    status.detail = "在 .env 里设置 MAILBOX=outlook，或 WATCH_OUTLOOK=1、WATCH_GMAIL=1。";
    writeStatus(status, dir);
    return status;
  }

  let latest = idleStatus(settingsUrl);
  const names = watched.map((name) => (name === "gmail" ? "Gmail" : "Outlook")).join("、");
  latest.detail = `正在监视 ${names}。`;

  for (const provider of watched) {
    const client = settings[provider];
    if (!providerReady(client)) {
      latest = {
        ...latest,
        notice: "error",
        headline: `${provider === "gmail" ? "Gmail" : "Outlook"} 还没有登录`,
        detail: "打开设置，用浏览器完成登录。",
        provider,
      };
      continue;
    }
    let token: string;
    try {
      token = await accessTokenFor(provider, settings, fetchImpl, dir);
    } catch (error) {
      latest = {
        ...latest,
        notice: "error",
        headline: `${provider === "gmail" ? "Gmail" : "Outlook"} 登录不可用`,
        detail: error instanceof Error ? error.message : "登录失败。",
        provider,
      };
      continue;
    }

    let listed: Array<{ id: string; subject: string }>;
    try {
      listed = await listInbox(provider, token, fetchImpl);
    } catch (error) {
      latest = {
        ...latest,
        notice: "error",
        headline: `${provider === "gmail" ? "Gmail" : "Outlook"} 读取失败`,
        detail: error instanceof Error ? error.message : "读取失败。",
        provider,
      };
      continue;
    }

    const known = seen.ids[provider] ?? [];
    let fresh: Array<{ id: string; subject: string }>;
    if (!seen.seeded[provider]) {
      try {
        fresh = await listUnread(provider, token, fetchImpl);
      } catch (error) {
        latest = {
          ...latest,
          notice: "error",
          headline: `${provider === "gmail" ? "Gmail" : "Outlook"} 读取失败`,
          detail: error instanceof Error ? error.message : "读取失败。",
          provider,
        };
        continue;
      }
      seen.ids[provider] = listed.map((item) => item.id);
      seen.seeded[provider] = true;
      saveSeen(seen, dir);
    } else {
      fresh = listed.filter((item) => !known.includes(item.id));
    }

    for (const item of fresh) {
      const arrived: PanelStatus = {
        watching: true,
        notice: "arrived",
        headline: "收到新邮件",
        detail: item.subject || "正在读取邮件。",
        provider,
        messageId: item.id,
        subject: item.subject,
        stopReason: "",
        draftPath: "",
        updatedAt: new Date().toISOString(),
        settingsUrl,
      };
      writeStatus(arrived, dir);

      try {
        const message = await readInboxMessage(provider, item.id, token, fetchImpl);
        writeStatus(
          {
            ...arrived,
            notice: "processing",
            headline: "正在处理新邮件",
            detail: message.subject || "正在生成回复草稿。",
            subject: message.subject,
          },
          dir,
        );
        const result = options.process
          ? await options.process(message.text)
          : await handleMail(options.root, message.text);
        const draftPath = result.draftReply ? path.join(result.runDir, "draft-reply.txt") : "";
        const notePath = result.notePath ?? path.join(result.runDir, "handling.txt");
        let disposition = "kept";
        let action = result.action ?? "";
        if (result.category === "spam" && settings.trashSpam) {
          try {
            await trashMessage(provider, message.id, token, fetchImpl);
            disposition = "trashed";
            action = "已移到已删除邮件，可以从那里恢复。";
          } catch (error) {
            disposition = "trash_failed";
            action = error instanceof Error ? `垃圾邮件没有移走：${error.message}` : "垃圾邮件没有移走。";
          }
        }
        saveHandled(
          {
            provider,
            messageId: message.id,
            subject: message.subject,
            category: result.category ?? "",
            importance: result.importance ?? "",
            suggestion: result.suggestion ?? "",
            summary: result.summary ?? "",
            action,
            disposition,
            draftPath,
            notePath: result.notePath ?? "",
            replySent: false,
            at: new Date().toISOString(),
          },
          dir,
        );
        const importanceLabel = result.importance === "important" ? "重要" : result.importance === "low" ? "较低" : "";
        latest = {
          watching: true,
          notice: "done",
          headline: result.importance === "important" ? "重要邮件已处理" : "新邮件已处理",
          detail: `${importanceLabel ? `${importanceLabel} · ` : ""}${message.subject || "（无主题）"} · ${result.suggestion || action || result.stopReason}${draftPath ? " · 草稿已保存" : ""}${disposition === "trashed" ? " · 已移到已删除邮件" : ""}`,
          provider,
          messageId: message.id,
          subject: message.subject,
          stopReason: result.stopReason,
          draftPath: draftPath || notePath,
          updatedAt: new Date().toISOString(),
          settingsUrl,
        };
        writeStatus(latest, dir);
      } catch (error) {
        latest = {
          ...arrived,
          notice: "error",
          headline: "新邮件处理失败",
          detail: error instanceof Error ? error.message : "处理失败。",
          updatedAt: new Date().toISOString(),
        };
        writeStatus(latest, dir);
      }
      seen.ids[provider] = remember(seen.ids[provider] ?? [], item.id);
      saveSeen(seen, dir);
    }

    if (!seen.seeded[provider]) {
      seen.seeded[provider] = true;
    }
  }

  if (latest.notice === "idle") writeStatus(latest, dir);
  return latest;
}

export function statusFile(dir = supportDir()): string {
  return statusPath(dir);
}
