export type MailboxName = "gmail" | "outlook";

export type MailMessage = {
  provider: MailboxName;
  id: string;
  text: string;
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

type Env = Record<string, string | undefined>;

type GmailPart = {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: { data?: string };
  parts?: GmailPart[];
};

function missing(names: string[]): never {
  throw new Error(`Missing mailbox configuration: ${names.join(", ")}`);
}

function required(env: Env, names: string[]): void {
  const absent = names.filter((name) => !env[name]);
  if (absent.length > 0) missing(absent);
}

function decodeBase64Url(data: string): string {
  const padded = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(padded, "base64").toString("utf8");
}

function headerValue(part: GmailPart | undefined, name: string): string {
  const match = part?.headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase());
  return match?.value ?? "";
}

function plainTextFromPart(part: GmailPart | undefined): string {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body?.data && !part.filename) {
    return decodeBase64Url(part.body.data);
  }
  for (const child of part.parts ?? []) {
    const text = plainTextFromPart(child);
    if (text) return text;
  }
  if (part.body?.data && !part.filename && (!part.mimeType || part.mimeType.startsWith("text/"))) {
    return decodeBase64Url(part.body.data);
  }
  return "";
}

export function formatGmailMessage(id: string, payload: GmailPart | undefined): string {
  const body = plainTextFromPart(payload).trim();
  return [
    `From: ${headerValue(payload, "From")}`,
    `To: ${headerValue(payload, "To")}`,
    `Subject: ${headerValue(payload, "Subject")}`,
    "",
    body,
  ].join("\n");
}

type OutlookMessage = {
  id?: string;
  subject?: string;
  from?: { emailAddress?: { address?: string; name?: string } };
  toRecipients?: Array<{ emailAddress?: { address?: string } }>;
  body?: { content?: string; contentType?: string };
};

export function formatOutlookMessage(message: OutlookMessage): string {
  const to = (message.toRecipients ?? [])
    .map((recipient) => recipient.emailAddress?.address ?? "")
    .filter(Boolean)
    .join(", ");
  return [
    `From: ${message.from?.emailAddress?.address ?? ""}`,
    `To: ${to}`,
    `Subject: ${message.subject ?? ""}`,
    "",
    (message.body?.content ?? "").trim(),
  ].join("\n");
}

async function readJson(response: Response, label: string): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`${label} failed with status ${response.status}.`);
  }
  return response.json();
}

async function gmailAccessToken(env: Env, fetchImpl: FetchLike): Promise<string> {
  if (env.GMAIL_ACCESS_TOKEN) return env.GMAIL_ACCESS_TOKEN;
  required(env, ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN"]);
  const body = new URLSearchParams({
    client_id: env.GMAIL_CLIENT_ID ?? "",
    client_secret: env.GMAIL_CLIENT_SECRET ?? "",
    refresh_token: env.GMAIL_REFRESH_TOKEN ?? "",
    grant_type: "refresh_token",
  });
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = (await readJson(response, "Gmail token refresh")) as { access_token?: string };
  if (!json.access_token) throw new Error("Gmail token refresh did not return an access token.");
  return json.access_token;
}

async function outlookAccessToken(env: Env, fetchImpl: FetchLike): Promise<string> {
  if (env.OUTLOOK_ACCESS_TOKEN) return env.OUTLOOK_ACCESS_TOKEN;
  required(env, ["OUTLOOK_CLIENT_ID", "OUTLOOK_REFRESH_TOKEN"]);
  const tenant = env.OUTLOOK_TENANT_ID || "common";
  const body = new URLSearchParams({
    client_id: env.OUTLOOK_CLIENT_ID ?? "",
    refresh_token: env.OUTLOOK_REFRESH_TOKEN ?? "",
    grant_type: "refresh_token",
    scope: "https://graph.microsoft.com/Mail.Read offline_access",
  });
  if (env.OUTLOOK_CLIENT_SECRET) body.set("client_secret", env.OUTLOOK_CLIENT_SECRET);
  const response = await fetchImpl(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = (await readJson(response, "Outlook token refresh")) as { access_token?: string };
  if (!json.access_token) throw new Error("Outlook token refresh did not return an access token.");
  return json.access_token;
}

async function gmailGet(fetchImpl: FetchLike, token: string, url: string): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { authorization: `Bearer ${token}` },
  });
  return readJson(response, "Gmail read");
}

async function outlookGet(fetchImpl: FetchLike, token: string, url: string): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      authorization: `Bearer ${token}`,
      prefer: 'outlook.body-content-type="text"',
    },
  });
  return readJson(response, "Outlook read");
}

export function selectedMailbox(env: Env = process.env): MailboxName {
  const value = env.MAILBOX;
  if (value === "gmail" || value === "outlook") return value;
  throw new Error("MAILBOX must be gmail or outlook.");
}

export async function readChosenMessage(
  env: Env = process.env,
  fetchImpl: FetchLike = fetch,
): Promise<MailMessage> {
  const provider = selectedMailbox(env);
  if (provider === "gmail") {
    const token = await gmailAccessToken(env, fetchImpl);
    let id = env.MAIL_MESSAGE_ID || env.GMAIL_MESSAGE_ID || "";
    if (!id) {
      const listed = (await gmailGet(
        fetchImpl,
        token,
        "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&labelIds=INBOX",
      )) as { messages?: Array<{ id?: string }> };
      id = listed.messages?.[0]?.id ?? "";
      if (!id) throw new Error("Gmail inbox has no message to read.");
    }
    const message = (await gmailGet(
      fetchImpl,
      token,
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`,
    )) as { id?: string; payload?: GmailPart };
    const messageId = message.id ?? id;
    return { provider, id: messageId, text: formatGmailMessage(messageId, message.payload) };
  }

  const token = await outlookAccessToken(env, fetchImpl);
  let id = env.MAIL_MESSAGE_ID || env.OUTLOOK_MESSAGE_ID || "";
  if (!id) {
    const listed = (await outlookGet(
      fetchImpl,
      token,
      "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$top=1&$orderby=receivedDateTime%20desc&$select=id",
    )) as { value?: Array<{ id?: string }> };
    id = listed.value?.[0]?.id ?? "";
    if (!id) throw new Error("Outlook inbox has no message to read.");
  }
  const message = (await outlookGet(
    fetchImpl,
    token,
    `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(id)}`,
  )) as OutlookMessage;
  const messageId = message.id ?? id;
  return { provider, id: messageId, text: formatOutlookMessage(message) };
}

export function summarizeMessage(message: MailMessage): string {
  return `${message.provider} message ${message.id}, ${message.text.length} characters`;
}
