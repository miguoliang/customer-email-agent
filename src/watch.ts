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

function importanceSentence(importance: string | undefined): string {
  if (importance === "important") return "这封比较重要，建议先看。";
  if (importance === "low") return "这封不太要紧，可以稍后看。";
  return "这封是普通邮件，不用马上处理。";
}

function categorySentence(category: string | undefined): string {
  if (category === "reply") return "类型：需要回复的邮件。";
  if (category === "notice") return "类型：通知，一般不用回复。";
  if (category === "receipt") return "类型：账单或回执。";
  if (category === "bug") return "类型：缺陷报告。";
  if (category === "spam") return "类型：垃圾邮件。";
  return "类型：普通邮件。";
}

export function formatHandledStatus(input: {
  subject: string;
  importance?: string;
  category?: string;
  summary?: string;
  suggestion?: string;
  action?: string;
  draftPath: string;
  disposition: string;
}): { headline: string; detail: string } {
  const headline =
    input.importance === "important"
      ? "看完了一封比较重要的邮件"
      : input.importance === "low"
        ? "看完了一封不太要紧的邮件"
        : "看完了一封普通邮件";
  const lines = [
    `主题：${input.subject || "（无主题）"}`,
    importanceSentence(input.importance),
    categorySentence(input.category),
  ];
  if (input.summary) lines.push(`内容大意：${input.summary}`);
  if (input.suggestion) lines.push(`建议：${input.suggestion}`);
  if (input.draftPath) lines.push(`已写好回复草稿，还没有发出。草稿在：${input.draftPath}`);
  else lines.push("没有写回复草稿。");
  if (input.disposition === "trashed") lines.push("这封已移到已删除邮件，可以从那里恢复。");
  else if (input.disposition === "trash_failed") lines.push(input.action || "垃圾邮件没有移走，仍留在收件箱。");
  else lines.push("这封还在收件箱里，没有删除。");
  lines.push("没有发出任何邮件。");
  return { headline, detail: lines.join("\n") };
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
        detail: "在 .env 里填好客户端信息，然后运行 npm run login -- outlook。Gmail 用 npm run login -- gmail。",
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
        const shown = formatHandledStatus({
          subject: message.subject,
          importance: result.importance,
          category: result.category,
          summary: result.summary,
          suggestion: result.suggestion || action,
          action,
          draftPath,
          disposition,
        });
        latest = {
          watching: true,
          notice: "done",
          headline: shown.headline,
          detail: shown.detail,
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
