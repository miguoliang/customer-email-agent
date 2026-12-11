import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveInsideRepo } from "./policy.ts";
import type { Action } from "./types.ts";

export type ToolContext = {
  repoPath: string;
  draftReply: string | null;
};

export type ToolOutcome = {
  ok: boolean;
  output: string;
  draftReply?: string;
  testsPassed?: boolean;
};

const SKIP_DIRS = new Set(["node_modules", ".git"]);

async function walk(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      files.push(...(await walk(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

function runCommand(command: string, args: string[], cwd: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: process.env });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, output });
    });
  });
}

export async function executeTool(context: ToolContext, action: Action): Promise<ToolOutcome> {
  switch (action.tool) {
    case "read_file": {
      const target = resolveInsideRepo(context.repoPath, String(action.args.path));
      if (!target) return { ok: false, output: "Path is outside the repository." };
      try {
        const text = await fs.readFile(target, "utf8");
        return { ok: true, output: text };
      } catch (error) {
        return { ok: false, output: error instanceof Error ? error.message : String(error) };
      }
    }
    case "search_code": {
      const query = action.args.query;
      if (typeof query !== "string" || query.length === 0) {
        return { ok: false, output: "search_code needs a query string." };
      }
      const files = await walk(context.repoPath);
      const hits: string[] = [];
      for (const file of files) {
        const text = await fs.readFile(file, "utf8");
        const lines = text.split("\n");
        lines.forEach((line, index) => {
          if (line.includes(query)) {
            const relative = path.relative(context.repoPath, file);
            hits.push(`${relative}:${index + 1}: ${line.trim()}`);
          }
        });
      }
      return {
        ok: true,
        output: hits.length > 0 ? hits.join("\n") : `No matches for ${query}.`,
      };
    }
    case "edit_file": {
      const target = resolveInsideRepo(context.repoPath, String(action.args.path));
      if (!target) return { ok: false, output: "Path is outside the repository." };
      const oldText = action.args.oldText;
      const newText = action.args.newText;
      if (typeof oldText !== "string" || typeof newText !== "string") {
        return { ok: false, output: "edit_file needs oldText and newText strings." };
      }
      const current = await fs.readFile(target, "utf8");
      const occurrences = current.split(oldText).length - 1;
      if (occurrences !== 1) {
        return { ok: false, output: `Expected one match for oldText, found ${occurrences}.` };
      }
      await fs.writeFile(target, current.replace(oldText, newText), "utf8");
      return { ok: true, output: `Updated ${path.relative(context.repoPath, target)}.` };
    }
    case "run_tests": {
      const result = await runCommand(process.execPath, ["--test", "test/coupon.test.js"], context.repoPath);
      const passed = result.code === 0;
      return {
        ok: passed,
        testsPassed: passed,
        output: `exitCode: ${result.code}\n${result.output.trim()}`,
      };
    }
    case "draft_reply": {
      const body = action.args.body;
      if (typeof body !== "string" || body.trim().length === 0) {
        return { ok: false, output: "draft_reply needs a body." };
      }
      return {
        ok: true,
        draftReply: body,
        output: "Reply drafted and left unsent for a person to confirm.",
      };
    }
    default:
      return { ok: false, output: `Unknown tool ${action.tool}.` };
  }
}
