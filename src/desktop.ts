import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSupportDir, supportDir } from "./store.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function panelBinary(dir = supportDir()): string {
  return path.join(dir, "bin", "CustomerEmailWidget");
}

export function buildPanel(dir = supportDir()): string {
  const script = path.join(root, "macos", "CustomerEmailWidget", "build.sh");
  const result = spawnSync("/bin/zsh", [script, dir], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error("桌面面板编译失败。");
  }
  return panelBinary(dir);
}

export function launchPanel(dir = supportDir()): void {
  ensureSupportDir(dir);
  const binary = fs.existsSync(panelBinary(dir)) ? panelBinary(dir) : buildPanel(dir);
  const child = spawn(binary, [], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, CUSTOMER_EMAIL_AGENT_HOME: dir },
  });
  child.unref();
}

export function openSettings(url: string): void {
  const child = spawn("open", [url], { stdio: "ignore", detached: true });
  child.unref();
}
