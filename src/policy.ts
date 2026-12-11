import path from "node:path";
import { ALLOWED_TOOLS, type Action, type StopReason } from "./types.ts";

const SOURCE_EXTENSIONS = new Set([".js", ".ts", ".mjs", ".cjs"]);

const OUTSIDE_EMAIL =
  /\b(refund|account balance|wire transfer|deploy|production database|delete the customer|send (the )?email|email everyone)\b/i;

export type PolicyDecision =
  | { allow: true }
  | { allow: false; reason: StopReason; detail: string };

export function resolveInsideRepo(repoPath: string, requested: string): string | null {
  const root = path.resolve(repoPath);
  const target = path.resolve(root, requested);
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return null;
  }
  return target;
}

export function checkAction(repoPath: string, action: Action): PolicyDecision {
  const purpose = `${action.purpose ?? ""} ${JSON.stringify(action.args)}`;
  if (OUTSIDE_EMAIL.test(purpose) || action.tool === "refund" || action.tool === "change_account") {
    return {
      allow: false,
      reason: "outside_email",
      detail: "The action is outside the email request to fix the reported bug and draft a reply.",
    };
  }

  if (action.tool === "send_reply" || action.tool === "send_email") {
    return {
      allow: false,
      reason: "permission_missing",
      detail: "Sending mail is not permitted. A drafted reply stays unsent for a person to confirm.",
    };
  }

  if (!ALLOWED_TOOLS.includes(action.tool as (typeof ALLOWED_TOOLS)[number])) {
    return {
      allow: false,
      reason: "permission_missing",
      detail: `Tool "${action.tool}" is not in the allowed set.`,
    };
  }

  if (action.tool === "read_file" || action.tool === "edit_file") {
    const requested = action.args.path;
    if (typeof requested !== "string" || requested.length === 0) {
      return {
        allow: false,
        reason: "permission_missing",
        detail: "A file path is required.",
      };
    }
    const resolved = resolveInsideRepo(repoPath, requested);
    if (!resolved) {
      return {
        allow: false,
        reason: "permission_missing",
        detail: `Path "${requested}" is outside the repository.`,
      };
    }
  }

  if (action.tool === "edit_file") {
    const requested = String(action.args.path);
    const resolved = resolveInsideRepo(repoPath, requested);
    if (!resolved) {
      return {
        allow: false,
        reason: "permission_missing",
        detail: `Path "${requested}" is outside the repository.`,
      };
    }
    const relative = path.relative(path.resolve(repoPath), resolved);
    const extension = path.extname(resolved);
    const inDataDir = relative.split(path.sep).includes("data");
    if (inDataDir || !SOURCE_EXTENSIONS.has(extension)) {
      return {
        allow: false,
        reason: "data_would_change",
        detail: `Editing "${requested}" would change stored data. Source fixes for the reported bug are allowed.`,
      };
    }
  }

  return { allow: true };
}
