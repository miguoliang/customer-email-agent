import fs from "node:fs/promises";
import path from "node:path";
import { handleMail } from "./mail-handler.ts";
import { subjectOf } from "./handler.ts";

export type LocalHandled = {
  file: string;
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
};

const rank: Record<string, number> = { important: 0, normal: 1, low: 2 };

async function ensureBox(boxDir: string): Promise<void> {
  await fs.mkdir(path.join(boxDir, "inbox"), { recursive: true });
  await fs.mkdir(path.join(boxDir, "processed"), { recursive: true });
  await fs.mkdir(path.join(boxDir, "trash"), { recursive: true });
}

async function uniqueTarget(dir: string, name: string): Promise<string> {
  const target = path.join(dir, name);
  try {
    await fs.access(target);
  } catch {
    return target;
  }
  const stamp = new Date().toISOString().replaceAll(":", "-");
  return path.join(dir, `${stamp}-${name}`);
}

function label(importance: string): string {
  if (importance === "important") return "重要";
  if (importance === "low") return "不太要紧";
  return "普通";
}

export function formatLocalReport(items: LocalHandled[]): string {
  const sorted = [...items].sort((a, b) => (rank[a.importance] ?? 9) - (rank[b.importance] ?? 9));
  const important = sorted.filter((item) => item.importance === "important");
  const lines = [
    `处理了 ${items.length} 封。重要 ${important.length} 封。邮件都没有发出。`,
    "",
  ];
  if (important.length > 0) {
    lines.push("重要邮件");
    for (const item of important) {
      lines.push(`- ${item.subject || "（无主题）"}`);
      lines.push(`  摘要：${item.summary}`);
      lines.push(`  建议：${item.suggestion}`);
      lines.push(`  结果：${item.action}`);
      if (item.draftPath) lines.push(`  草稿：${item.draftPath}`);
    }
    lines.push("");
  }
  const rest = sorted.filter((item) => item.importance !== "important");
  if (rest.length > 0) {
    lines.push("其他邮件");
    for (const item of rest) {
      const moved = item.disposition === "trashed" ? "已移到垃圾箱，可以移回" : "留在已处理";
      lines.push(`- [${label(item.importance)}] ${item.subject || "（无主题）"} · ${moved}`);
      lines.push(`  摘要：${item.summary}`);
      lines.push(`  建议：${item.suggestion}`);
      lines.push(`  结果：${item.action}`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export async function processLocalMailbox(
  root: string,
  boxDir: string,
  trashSpam = true,
): Promise<LocalHandled[]> {
  await ensureBox(boxDir);
  const inbox = path.join(boxDir, "inbox");
  const names = (await fs.readdir(inbox))
    .filter((name) => name.endsWith(".txt") && !name.startsWith("."))
    .sort();
  const handled: LocalHandled[] = [];

  for (const name of names) {
    const source = path.join(inbox, name);
    const stat = await fs.stat(source);
    if (!stat.isFile()) continue;
    const text = await fs.readFile(source, "utf8");
    const result = await handleMail(root, text, null);
    let disposition = "kept";
    let action = result.action;
    let destDir = path.join(boxDir, "processed");
    if (result.category === "spam" && trashSpam) {
      destDir = path.join(boxDir, "trash");
      disposition = "trashed";
      action = "已移到本地垃圾箱，可以从那里移回。";
    }
    const dest = await uniqueTarget(destDir, name);
    await fs.rename(source, dest);
    handled.push({
      file: name,
      subject: subjectOf(text) || "",
      category: result.category,
      importance: result.importance,
      suggestion: result.suggestion,
      summary: result.summary,
      action,
      disposition,
      draftPath: result.draftReply ? path.join(result.runDir, "draft-reply.txt") : "",
      notePath: result.notePath,
      replySent: false,
    });
  }

  const previous = await readHandled(boxDir);
  const next = [...handled, ...previous].slice(0, 50);
  await fs.writeFile(path.join(boxDir, "handled.json"), `${JSON.stringify(next, null, 2)}\n`, "utf8");
  const report = formatLocalReport(handled);
  await fs.writeFile(path.join(boxDir, "report.txt"), report, "utf8");
  return handled;
}

async function readHandled(boxDir: string): Promise<LocalHandled[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(boxDir, "handled.json"), "utf8")) as LocalHandled[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function copyDir(from: string, to: string): Promise<void> {
  await fs.mkdir(to, { recursive: true });
  const entries = await fs.readdir(from, { withFileTypes: true });
  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) await copyDir(source, target);
    else await fs.copyFile(source, target);
  }
}
