import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

const SECRET_KEYS = [
  "clientSecret",
  "refreshToken",
  "accessToken",
] as const;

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

export function settingsPath(dir = supportDir()): string {
  return path.join(dir, "settings.json");
}

export function secretsPath(dir = supportDir()): string {
  return path.join(dir, "secrets.json");
}

export function statusPath(dir = supportDir()): string {
  return path.join(dir, "status.json");
}

export function seenPath(dir = supportDir()): string {
  return path.join(dir, "seen.json");
}

export function loadSettings(dir = supportDir()): WatchSettings {
  const base = emptySettings();
  const pub = readJson<Partial<WatchSettings>>(settingsPath(dir), {});
  const secrets = readJson<Partial<Record<ProviderName, Partial<ProviderSecrets>>>>(secretsPath(dir), {});
  base.watchGmail = pub.watchGmail === true;
  base.watchOutlook = pub.watchOutlook === true;
  base.trashSpam = pub.trashSpam !== false;
  if (typeof pub.pollSeconds === "number" && Number.isFinite(pub.pollSeconds)) {
    base.pollSeconds = Math.min(300, Math.max(5, Math.round(pub.pollSeconds)));
  }
  for (const name of ["gmail", "outlook"] as const) {
    const fromPub = (pub[name] ?? {}) as Partial<ProviderSecrets>;
    const fromSecret = secrets[name] ?? {};
    base[name] = {
      ...emptyProvider(),
      clientId: typeof fromPub.clientId === "string" ? fromPub.clientId : "",
      tenantId: typeof fromPub.tenantId === "string" && fromPub.tenantId ? fromPub.tenantId : "common",
      account: typeof fromPub.account === "string" ? fromPub.account : "",
      clientSecret: typeof fromSecret.clientSecret === "string" ? fromSecret.clientSecret : "",
      refreshToken: typeof fromSecret.refreshToken === "string" ? fromSecret.refreshToken : "",
      accessToken: typeof fromSecret.accessToken === "string" ? fromSecret.accessToken : "",
      accessExpiresAt: typeof fromSecret.accessExpiresAt === "number" ? fromSecret.accessExpiresAt : 0,
    };
  }
  return base;
}

export function saveSettings(settings: WatchSettings, dir = supportDir()): void {
  ensureSupportDir(dir);
  writePrivate(settingsPath(dir), {
    watchGmail: settings.watchGmail,
    watchOutlook: settings.watchOutlook,
    trashSpam: settings.trashSpam,
    pollSeconds: settings.pollSeconds,
    gmail: {
      clientId: settings.gmail.clientId,
      tenantId: settings.gmail.tenantId,
      account: settings.gmail.account,
    },
    outlook: {
      clientId: settings.outlook.clientId,
      tenantId: settings.outlook.tenantId,
      account: settings.outlook.account,
    },
  });
  writePrivate(secretsPath(dir), {
    gmail: {
      clientSecret: settings.gmail.clientSecret,
      refreshToken: settings.gmail.refreshToken,
      accessToken: settings.gmail.accessToken,
      accessExpiresAt: settings.gmail.accessExpiresAt,
    },
    outlook: {
      clientSecret: settings.outlook.clientSecret,
      refreshToken: settings.outlook.refreshToken,
      accessToken: settings.outlook.accessToken,
      accessExpiresAt: settings.outlook.accessExpiresAt,
    },
  });
}

export function publicSettings(settings: WatchSettings): Record<string, unknown> {
  const describe = (provider: ProviderSecrets) => ({
    clientId: provider.clientId,
    tenantId: provider.tenantId,
    account: provider.account,
    hasClientSecret: provider.clientSecret.length > 0,
    connected: provider.refreshToken.length > 0 || provider.accessToken.length > 0,
  });
  return {
    watchGmail: settings.watchGmail,
    watchOutlook: settings.watchOutlook,
    trashSpam: settings.trashSpam,
    pollSeconds: settings.pollSeconds,
    gmail: describe(settings.gmail),
    outlook: describe(settings.outlook),
  };
}

export function containsSecretText(text: string, settings: WatchSettings): boolean {
  for (const name of ["gmail", "outlook"] as const) {
    for (const key of SECRET_KEYS) {
      const value = settings[name][key];
      if (value && text.includes(value)) return true;
    }
  }
  return false;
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
