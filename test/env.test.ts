import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadProjectEnv } from "../src/env.ts";

test("a value from .env is read and an existing environment variable wins", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "customer-email-agent-env-"));
  await fs.writeFile(
    path.join(dir, ".env"),
    ["AGENT_MODEL=from-file", "OPENAI_MODEL=from-file", "OPENAI_API_KEY=placeholder-from-file"].join("\n") + "\n",
    "utf8",
  );

  const previous = {
    AGENT_MODEL: process.env.AGENT_MODEL,
    OPENAI_MODEL: process.env.OPENAI_MODEL,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  };

  delete process.env.AGENT_MODEL;
  delete process.env.OPENAI_API_KEY;
  process.env.OPENAI_MODEL = "already-set";

  try {
    loadProjectEnv(dir);
    assert.equal(process.env.AGENT_MODEL, "from-file");
    assert.equal(process.env.OPENAI_API_KEY, "placeholder-from-file");
    assert.equal(process.env.OPENAI_MODEL, "already-set");
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await fs.rm(dir, { recursive: true, force: true });
  }
});
