import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPanel, launchPanel, openSettings } from "./desktop.ts";
import { startSettingsServer } from "./settings-server.ts";
import { ensureSupportDir, idleStatus, loadSettings, supportDir, writeStatus } from "./store.ts";
import { pollOnce } from "./watch.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function runService(options: { openPage: boolean; showPanel: boolean }): Promise<void> {
  const dir = ensureSupportDir(supportDir());
  let server;
  try {
    server = await startSettingsServer({ dir, port: 47821 });
  } catch {
    server = await startSettingsServer({ dir, port: 0 });
  }

  writeStatus(idleStatus(server.url), dir);
  fs.writeFileSync(path.join(dir, "service.json"), `${JSON.stringify({ settingsUrl: server.url, pid: process.pid })}\n`, {
    mode: 0o600,
  });

  if (options.showPanel && process.env.CUSTOMER_EMAIL_AGENT_NO_PANEL !== "1") {
    try {
      buildPanel(dir);
      launchPanel(dir);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "桌面面板未能启动。");
    }
  }

  if (options.openPage) openSettings(server.url);

  console.log(`设置页面: ${server.url}`);
  console.log("监视已启动。新邮件会标出是否重要，并给出处理建议。需要回复时会保存草稿。邮件不会发出。明确的垃圾邮件会移到已删除邮件。");

  let busy = false;
  let lastPoll = 0;
  const tick = async () => {
    if (busy) return;
    const waitMs = loadSettings(dir).pollSeconds * 1000;
    if (lastPoll !== 0 && Date.now() - lastPoll < waitMs) return;
    busy = true;
    lastPoll = Date.now();
    try {
      const status = await pollOnce({ root, dir, settingsUrl: server.url });
      if (status.notice === "done" || status.notice === "error") {
        console.log(`${status.headline}: ${status.detail}`);
      }
    } catch (error) {
      const status = idleStatus(server.url);
      status.notice = "error";
      status.headline = "监视出错";
      status.detail = error instanceof Error ? error.message : "监视失败。";
      writeStatus(status, dir);
    } finally {
      busy = false;
    }
  };

  await tick();
  const timer = setInterval(() => {
    void tick();
  }, 1000);

  const stop = () => {
    clearInterval(timer);
    void server.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
