import crypto from "node:crypto";
import http from "node:http";
import { spawn } from "node:child_process";
import type { FetchLike } from "./mailbox.ts";
import type { ProviderName, ProviderSecrets, WatchSettings } from "./store.ts";
import { loadSettings, saveSettings } from "./store.ts";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
export const OUTLOOK_SCOPE = "https://graph.microsoft.com/Mail.ReadWrite offline_access";

export type PendingLogin = {
  provider: ProviderName;
  state: string;
  verifier: string;
  redirectUri: string;
  createdAt: number;
};

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(48).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function authorizationUrl(
  provider: ProviderName,
  settings: WatchSettings,
  redirectUri: string,
  state: string,
  challenge: string,
): string {
  if (provider === "gmail") {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", settings.gmail.clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", GMAIL_SCOPE);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    return url.toString();
  }
  const tenant = settings.outlook.tenantId || "common";
  const url = new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", settings.outlook.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", OUTLOOK_SCOPE);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  return url.toString();
}

export function openSystemBrowser(url: string): void {
  const child = spawn("open", [url], { stdio: "ignore", detached: true });
  child.unref();
}

function listen(server: http.Server, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("OAuth callback did not get a local port."));
        return;
      }
      resolve(address.port);
    });
  });
}

export async function startLogin(
  provider: ProviderName,
  options: {
    dir?: string;
    openBrowser?: (url: string) => void;
    fetchImpl?: FetchLike;
    timeoutMs?: number;
  } = {},
): Promise<{ url: string; finished: Promise<string> }> {
  const settings = loadSettings(options.dir);
  const client = settings[provider];
  if (!client.clientId) {
    throw new Error(provider === "gmail" ? "请先在 .env 里填写 GMAIL_CLIENT_ID。" : "请先在 .env 里填写 OUTLOOK_CLIENT_ID。");
  }
  if (provider === "gmail" && !client.clientSecret) {
    throw new Error("请先在 .env 里填写 GMAIL_CLIENT_SECRET。");
  }

  const pending: PendingLogin = {
    provider,
    state: crypto.randomBytes(16).toString("hex"),
    verifier: "",
    redirectUri: "",
    createdAt: Date.now(),
  };
  const pkce = createPkce();
  pending.verifier = pkce.verifier;

  let resolveDone: (value: string) => void = () => undefined;
  let rejectDone: (error: Error) => void = () => undefined;
  const finished = new Promise<string>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  const host = provider === "gmail" ? "127.0.0.1" : "localhost";
  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const requestUrl = new URL(req.url ?? "/", `http://${host}`);
        if (requestUrl.searchParams.get("state") !== pending.state) {
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
          res.end("登录状态不匹配。");
          return;
        }
        const error = requestUrl.searchParams.get("error");
        if (error) {
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
          res.end("登录没有完成。可以关闭此页面。");
          rejectDone(new Error("邮箱登录没有完成。"));
          server.close();
          return;
        }
        const code = requestUrl.searchParams.get("code");
        if (!code) {
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
          res.end("没有收到授权码。");
          return;
        }
        await exchangeCode(provider, code, pending, options.dir, options.fetchImpl ?? fetch);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<!doctype html><meta charset=\"utf-8\"><p>登录已完成。可以关闭此页面。</p>");
        resolveDone("connected");
        server.close();
      } catch (error) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("登录交换失败。可以关闭此页面。");
        rejectDone(error instanceof Error ? error : new Error("登录交换失败。"));
        server.close();
      }
    })();
  });

  const port = await listen(server, host);
  pending.redirectUri = provider === "gmail" ? `http://127.0.0.1:${port}` : `http://localhost:${port}`;
  const url = authorizationUrl(provider, settings, pending.redirectUri, pending.state, pkce.challenge);
  console.log(`请在浏览器打开这个地址完成登录：${url}`);
  (options.openBrowser ?? openSystemBrowser)(url);

  const timeout = setTimeout(() => {
    server.close();
    rejectDone(new Error("等待浏览器登录超时。"));
  }, options.timeoutMs ?? 5 * 60_000);
  void finished.finally(() => clearTimeout(timeout)).catch(() => undefined);

  return { url, finished };
}

async function exchangeCode(
  provider: ProviderName,
  code: string,
  pending: PendingLogin,
  dir: string | undefined,
  fetchImpl: FetchLike,
): Promise<void> {
  const settings = loadSettings(dir);
  const client = settings[provider];
  const body = new URLSearchParams({
    client_id: client.clientId,
    code,
    code_verifier: pending.verifier,
    grant_type: "authorization_code",
    redirect_uri: pending.redirectUri,
  });
  if (client.clientSecret) body.set("client_secret", client.clientSecret);
  if (provider === "outlook") body.set("scope", OUTLOOK_SCOPE);

  const tokenUrl =
    provider === "gmail"
      ? "https://oauth2.googleapis.com/token"
      : `https://login.microsoftonline.com/${encodeURIComponent(client.tenantId || "common")}/oauth2/v2.0/token`;
  const response = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) throw new Error("授权码交换失败。");
  const json = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!json.access_token) throw new Error("登录没有返回访问令牌。");
  applyTokens(client, json);
  if (provider === "gmail") {
    try {
      const profile = await fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
        method: "GET",
        headers: { authorization: `Bearer ${client.accessToken}` },
      });
      if (profile.ok) {
        const info = (await profile.json()) as { emailAddress?: string };
        if (info.emailAddress) client.account = info.emailAddress;
      }
    } catch {
      // Account label is optional. Tokens are already stored.
    }
  }
  saveSettings(settings, dir);
}

export function applyTokens(
  client: ProviderSecrets,
  json: { access_token?: string; refresh_token?: string; expires_in?: number },
): void {
  if (json.access_token) client.accessToken = json.access_token;
  if (json.refresh_token) client.refreshToken = json.refresh_token;
  const lifetime = typeof json.expires_in === "number" ? json.expires_in : 0;
  client.accessExpiresAt = Date.now() + Math.max(0, lifetime - 60) * 1000;
}

export async function accessTokenFor(
  provider: ProviderName,
  settings: WatchSettings,
  fetchImpl: FetchLike = fetch,
  dir?: string,
): Promise<string> {
  const client = settings[provider];
  if (client.accessToken && client.accessExpiresAt > Date.now()) return client.accessToken;
  if (client.accessToken && !client.refreshToken) return client.accessToken;
  if (!client.clientId || !client.refreshToken) {
    if (client.accessToken) return client.accessToken;
    throw new Error(provider === "gmail" ? "Gmail 还没有访问令牌。请在 .env 里填写，或运行 npm run login -- gmail。" : "Outlook 还没有访问令牌。请在 .env 里填写，或运行 npm run login -- outlook。");
  }

  const body = new URLSearchParams({
    client_id: client.clientId,
    refresh_token: client.refreshToken,
    grant_type: "refresh_token",
  });
  if (client.clientSecret) body.set("client_secret", client.clientSecret);
  if (provider === "outlook") body.set("scope", OUTLOOK_SCOPE);
  const tokenUrl =
    provider === "gmail"
      ? "https://oauth2.googleapis.com/token"
      : `https://login.microsoftonline.com/${encodeURIComponent(client.tenantId || "common")}/oauth2/v2.0/token`;
  const response = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) throw new Error(provider === "gmail" ? "Gmail 刷新登录失败。" : "Outlook 刷新登录失败。");
  const json = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!json.access_token) throw new Error("刷新登录没有返回访问令牌。");
  applyTokens(client, json);
  saveSettings(settings, dir);
  return client.accessToken;
}
