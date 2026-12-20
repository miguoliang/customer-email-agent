import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSupportDir, idleStatus, loadSettings, supportDir, writeStatus } from "./store.ts";
import { pollOnce } from "./watch.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function runService(): Promise<void> {
  const dir = ensureSupportDir(supportDir());
  writeStatus(idleStatus(""), dir);
  console.log("监视已启动。配置来自 .env。新邮件会标出是否重要，并给出处理建议。需要回复时会保存草稿。邮件不会发出。明确的垃圾邮件会移到已删除邮件。");

  let busy = false;
  let lastPoll = 0;
  const tick = async () => {
    if (busy) return;
    const waitMs = loadSettings(dir).pollSeconds * 1000;
    if (lastPoll !== 0 && Date.now() - lastPoll < waitMs) return;
    busy = true;
    lastPoll = Date.now();
    try {
      const status = await pollOnce({ root, dir });
      if (status.notice === "done") {
        console.log("");
        console.log(status.headline);
        console.log(status.detail);
      } else if (status.notice === "error" || status.notice === "idle") {
        console.log(`${status.headline}。${status.detail}`);
      }
    } catch (error) {
      const status = idleStatus("");
      status.notice = "error";
      status.headline = "监视出错";
      status.detail = error instanceof Error ? error.message : "监视失败。";
      writeStatus(status, dir);
      console.error(`${status.headline}: ${status.detail}`);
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
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
