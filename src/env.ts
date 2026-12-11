import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Load `.env` from the project root. Variables already set in the environment are kept. */
export function loadProjectEnv(root: string = projectRoot): void {
  const file = path.join(root, ".env");
  if (!fs.existsSync(file)) return;
  process.loadEnvFile(file);
}
