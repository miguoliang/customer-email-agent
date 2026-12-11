import crypto from "node:crypto";
import http from "node:http";
import { startLogin } from "./oauth.ts";
import { settingsPage } from "./settings-page.ts";
import {
  containsSecretText,
  loadHandled,
  loadSettings,
  publicSettings,
  saveSettings,
  supportDir,
  type WatchSettings,
} from "./store.ts";
import type { FetchLike } from "./mailbox.ts";

export type SettingsServer = {
  port: number;
  url: string;
  close: () => Promise<void>;
};

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 64_000) {
        reject(new Error("请求过大。"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, settings?: WatchSettings): void {
  const text = JSON.stringify(body);
  if (settings && containsSecretText(text, settings)) {
    res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "响应被拦截，避免显示密钥。" }));
    return;
  }
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
}

function applyPublicSave(current: WatchSettings, body: Record<string, unknown>): WatchSettings {
  current.watchGmail = body.watchGmail === true;
  current.watchOutlook = body.watchOutlook === true;
  if (typeof body.trashSpam === "boolean") current.trashSpam = body.trashSpam;
  if (typeof body.pollSeconds === "number") {
    current.pollSeconds = Math.min(300, Math.max(5, Math.round(body.pollSeconds)));
  }
  if (typeof body.gmailClientId === "string") current.gmail.clientId = body.gmailClientId.trim();
  if (typeof body.gmailClientSecret === "string" && body.gmailClientSecret.length > 0) {
    current.gmail.clientSecret = body.gmailClientSecret;
  }
  if (typeof body.outlookClientId === "string") current.outlook.clientId = body.outlookClientId.trim();
  if (typeof body.outlookClientSecret === "string" && body.outlookClientSecret.length > 0) {
    current.outlook.clientSecret = body.outlookClientSecret;
  }
  if (typeof body.outlookTenant === "string" && body.outlookTenant.trim()) {
    current.outlook.tenantId = body.outlookTenant.trim();
  }
  return current;
}

export async function startSettingsServer(options: {
  dir?: string;
  port?: number;
  fetchImpl?: FetchLike;
  openBrowser?: (url: string) => void;
} = {}): Promise<SettingsServer> {
  const dir = options.dir ?? supportDir();
  const csrf = crypto.randomBytes(16).toString("hex");
  let loginNote = "";

  const server = http.createServer((req, res) => {
    void (async () => {
      const host = req.headers.host ?? "";
      if (!/^127\.0\.0\.1:\d+$/.test(host) && !/^localhost:\d+$/.test(host)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("只接受本机访问。");
        return;
      }
      const url = new URL(req.url ?? "/", `http://${host}`);
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(settingsPage(csrf));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/settings") {
        const settings = loadSettings(dir);
        sendJson(res, 200, { ...publicSettings(settings), loginNote }, settings);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/status") {
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/handled") {
        const settings = loadSettings(dir);
        sendJson(res, 200, { items: loadHandled(dir) }, settings);
        return;
      }

      if (req.method !== "POST") {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("未找到。");
        return;
      }
      if (req.headers["x-csrf-token"] !== csrf) {
        sendJson(res, 403, { error: "设置请求无效。" });
        return;
      }

      const raw = await readBody(req);
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

      if (url.pathname === "/api/settings") {
        const settings = applyPublicSave(loadSettings(dir), body);
        saveSettings(settings, dir);
        sendJson(res, 200, publicSettings(settings), settings);
        return;
      }

      if (url.pathname === "/api/disconnect/gmail" || url.pathname === "/api/disconnect/outlook") {
        const settings = loadSettings(dir);
        const name = url.pathname.endsWith("gmail") ? "gmail" : "outlook";
        settings[name].refreshToken = "";
        settings[name].accessToken = "";
        settings[name].accessExpiresAt = 0;
        settings[name].account = "";
        saveSettings(settings, dir);
        sendJson(res, 200, publicSettings(settings), settings);
        return;
      }

      if (url.pathname === "/api/login/gmail" || url.pathname === "/api/login/outlook") {
        const provider = url.pathname.endsWith("gmail") ? "gmail" : "outlook";
        try {
          const started = await startLogin(provider, {
            dir,
            fetchImpl: options.fetchImpl,
            openBrowser: options.openBrowser,
          });
          loginNote = "已打开浏览器，请完成登录。";
          void started.finished
            .then(() => {
              loginNote = "登录已完成。";
            })
            .catch((error: unknown) => {
              loginNote = error instanceof Error ? error.message : "登录没有完成。";
            });
          sendJson(res, 200, { message: loginNote, started: true });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : "无法开始登录。" });
        }
        return;
      }

      sendJson(res, 404, { error: "未找到。" });
    })().catch(() => {
      sendJson(res, 500, { error: "设置服务出错。" });
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 47821, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("设置服务没有拿到端口。"));
        return;
      }
      resolve(address.port);
    });
  });

  return {
    port,
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
