import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectRoot } from "./env.ts";

export type ProviderName = "gmail" | "outlook";

export type ProviderSecrets = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  accessToken: string;
  accessExpiresAt: number;
  tenantId: string;
  account: string;
};

export type WatchSettings = {
  watchGmail: boolean;
  watchOutlook: boolean;
  trashSpam: boolean;
  pollSeconds: number;
  gmail: ProviderSecrets;
  outlook: ProviderSecrets;
};

export type PanelStatus = {
  watching: boolean;
  notice: "idle" | "arrived" | "processing" | "done" | "error";
  headline: string;
  detail: string;
  provider: string;
  messageId: string;
  subject: string;
  stopReason: string;
  draftPath: string;
  updatedAt: string;
  settingsUrl: string;
};

export type SeenState = {
  seeded: Record<string, boolean>;
  ids: Record<string, string[]>;
};

let runtimeTokens: Partial<Record<ProviderName, Pick<ProviderSecrets, "accessToken" | "refreshToken" | "accessExpiresAt" | "account">>> = {};

export function envFilePath(): string {
  return process.env.CUSTOMER_EMAIL_AGENT_ENV || path.join(projectRoot, ".env");
}

export function supportDir(): string {
  return (
    process.env.CUSTOMER_EMAIL_AGENT_HOME ||
    path.join(os.homedir(), "Library", "Application Support", "CustomerEmailAgent")
  );
}

function emptyProvider(): ProviderSecrets {
  return {
    clientId: "",
    clientSecret: "",
    refreshToken: "",
    accessToken: "",
    accessExpiresAt: 0,
    tenantId: "common",
    account: "",
  };
}

export function emptySettings(): WatchSettings {
  return {
    watchGmail: false,
    watchOutlook: false,
    trashSpam: true,
    pollSeconds: 20,
    gmail: emptyProvider(),
    outlook: emptyProvider(),
  };
}

function flag(value: string | undefined): boolean | null {
  if (value === undefined || value === "") return null;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return null;
}

function envText(name: string): string {
  return process.env[name]?.trim() ?? "";
}

function providerFromEnv(name: ProviderName): ProviderSecrets {
  const prefix = name === "gmail" ? "GMAIL" : "OUTLOOK";
  const provider = emptyProvider();
  provider.clientId = envText(`${prefix}_CLIENT_ID`);
  provider.clientSecret = envText(`${prefix}_CLIENT_SECRET`);
  provider.refreshToken = envText(`${prefix}_REFRESH_TOKEN`);
  provider.accessToken = envText(`${prefix}_ACCESS_TOKEN`);
  if (name === "outlook") provider.tenantId = envText("OUTLOOK_TENANT_ID") || "consumers";
  const cached = runtimeTokens[name];
  if (cached?.accessToken) {
    provider.accessToken = cached.accessToken;
    provider.refreshToken = cached.refreshToken || provider.refreshToken;
    provider.accessExpiresAt = cached.accessExpiresAt;
    provider.account = cached.account;
  }
  return provider;
}

export function ensureSupportDir(dir = supportDir()): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writePrivate(file: string, value: unknown): void {
  const dir = path.dirname(file);
  ensureSupportDir(dir);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
}

export function statusPath(dir = supportDir()): string {
  return path.join(dir, "status.json");
}

export function seenPath(dir = supportDir()): string {
  return path.join(dir, "seen.json");
}

export function loadSettings(_dir = supportDir()): WatchSettings {
  const base = emptySettings();
  base.gmail = providerFromEnv("gmail");
  base.outlook = providerFromEnv("outlook");
  const mailbox = envText("MAILBOX").toLowerCase();
  const watchGmail = flag(process.env.WATCH_GMAIL);
  const watchOutlook = flag(process.env.WATCH_OUTLOOK);
  base.watchGmail = watchGmail ?? (mailbox === "gmail" || (watchGmail === null && mailbox === "" && Boolean(base.gmail.accessToken || base.gmail.refreshToken)));
  base.watchOutlook =
    watchOutlook ??
    (mailbox === "outlook" ||
      mailbox === "hotmail" ||
      (watchOutlook === null && mailbox === "" && Boolean(base.outlook.accessToken || base.outlook.refreshToken)));
  if (mailbox === "gmail") base.watchOutlook = watchOutlook === true;
  if (mailbox === "outlook" || mailbox === "hotmail") base.watchGmail = watchGmail === true;
  const trash = flag(process.env.TRASH_SPAM);
  base.trashSpam = trash ?? true;
  const poll = Number(process.env.POLL_SECONDS);
  if (Number.isFinite(poll) && poll > 0) base.pollSeconds = Math.min(300, Math.max(5, Math.round(poll)));
  return base;
}

export function writeEnvValues(values: Record<string, string>, file = envFilePath()): void {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    text = "";
  }
  const lines = text.length > 0 ? text.replace(/\n$/, "").split("\n") : [];
  const seen = new Set<string>();
  const next = lines.map((line) => {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
    if (!match) return line;
    const key = match[1] ?? "";
    if (!(key in values)) return line;
    seen.add(key);
    return `${key}=${values[key]}`;
  });
  for (const [key, value] of Object.entries(values)) {
    if (!seen.has(key)) next.push(`${key}=${value}`);
    process.env[key] = value;
  }
  fs.writeFileSync(file, `${next.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

export function saveSettings(settings: WatchSettings, _dir = supportDir()): void {
  runtimeTokens = {
    gmail: {
      accessToken: settings.gmail.accessToken,
      refreshToken: settings.gmail.refreshToken,
      accessExpiresAt: settings.gmail.accessExpiresAt,
      account: settings.gmail.account,
    },
    outlook: {
      accessToken: settings.outlook.accessToken,
      refreshToken: settings.outlook.refreshToken,
      accessExpiresAt: settings.outlook.accessExpiresAt,
      account: settings.outlook.account,
    },
  };
  const values: Record<string, string> = {};
  if (settings.gmail.accessToken) values.GMAIL_ACCESS_TOKEN = settings.gmail.accessToken;
  if (settings.gmail.refreshToken) values.GMAIL_REFRESH_TOKEN = settings.gmail.refreshToken;
  if (settings.outlook.accessToken) values.OUTLOOK_ACCESS_TOKEN = settings.outlook.accessToken;
  if (settings.outlook.refreshToken) values.OUTLOOK_REFRESH_TOKEN = settings.outlook.refreshToken;
  if (Object.keys(values).length > 0) writeEnvValues(values);
}

export function resetRuntimeTokens(): void {
  runtimeTokens = {};
}

export function idleStatus(settingsUrl: string): PanelStatus {
  return {
    watching: true,
    notice: "idle",
    headline: "正在监视邮箱",
    detail: "有新邮件时会在这里显示处理结果。",
    provider: "",
    messageId: "",
    subject: "",
    stopReason: "",
    draftPath: "",
    updatedAt: new Date().toISOString(),
    settingsUrl,
  };
}

export function writeStatus(status: PanelStatus, dir = supportDir()): void {
  ensureSupportDir(dir);
  const file = statusPath(dir);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(status, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}

export function loadSeen(dir = supportDir()): SeenState {
  const seen = readJson<SeenState>(seenPath(dir), { seeded: {}, ids: {} });
  return {
    seeded: seen.seeded ?? {},
    ids: seen.ids ?? {},
  };
}

export function saveSeen(seen: SeenState, dir = supportDir()): void {
  writePrivate(seenPath(dir), seen);
}

export type HandledRecord = {
  provider: string;
  messageId: string;
  subject: string;
  category: string;
  importance: string;
  suggestion: string;
  summary: string;
  action: string;
  disposition: string;
  draftPath: string;
  notePath: string;
  replySent: false;
  at: string;
};

export function handledPath(dir = supportDir()): string {
  return path.join(dir, "handled.json");
}

export function loadHandled(dir = supportDir()): HandledRecord[] {
  const items = readJson<HandledRecord[]>(handledPath(dir), []);
  return Array.isArray(items) ? items : [];
}

export function saveHandled(item: HandledRecord, dir = supportDir()): void {
  const next = [item, ...loadHandled(dir)].slice(0, 50);
  writePrivate(handledPath(dir), next);
}

export function providerReady(provider: ProviderSecrets): boolean {
  return Boolean(provider.accessToken || (provider.clientId && provider.refreshToken));
}
