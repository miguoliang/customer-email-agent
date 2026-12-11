import type { Action, AgentModel, ModelInput, ModelTurn } from "./types.ts";

function prompt(input: ModelInput): string {
  return [
    "You are fixing a customer email. Choose exactly one next action.",
    "Reply with JSON only: {\"thought\":\"...\",\"action\":{\"tool\":\"...\",\"args\":{},\"purpose\":\"...\"}}",
    `Repository: ${input.repoPath}`,
    `Allowed tools: ${input.allowedTools.join(", ")}`,
    "Stop conditions:",
    ...input.stopConditions.map((item) => `- ${item}`),
    "Email:",
    input.email,
    "History:",
    input.history.length === 0 ? "(none)" : JSON.stringify(input.history, null, 2),
  ].join("\n");
}

function parseTurn(text: string): ModelTurn {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) {
    throw new Error("Model response did not contain a JSON action.");
  }
  const parsed = JSON.parse(text.slice(start, end + 1)) as {
    thought?: unknown;
    action?: { tool?: unknown; args?: unknown; purpose?: unknown };
  };
  if (typeof parsed.thought !== "string" || typeof parsed.action?.tool !== "string") {
    throw new Error("Model response JSON was missing thought or action.tool.");
  }
  const args =
    parsed.action.args && typeof parsed.action.args === "object" && !Array.isArray(parsed.action.args)
      ? (parsed.action.args as Record<string, unknown>)
      : {};
  const action: Action = { tool: parsed.action.tool, args };
  if (typeof parsed.action.purpose === "string") action.purpose = parsed.action.purpose;
  return { thought: parsed.thought, action };
}

async function chooseOpenAI(input: ModelInput): Promise<ModelTurn> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OPENAI_API_KEY is not set.");
  const base = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1";
  const model = process.env.OPENAI_MODEL ?? "gpt-4.1-mini";
  const response = await fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [{ role: "user", content: prompt(input) }],
    }),
  });
  if (!response.ok) {
    throw new Error(`OpenAI request failed with status ${response.status}.`);
  }
  const body = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return parseTurn(body.choices?.[0]?.message?.content ?? "");
}

async function chooseAnthropic(input: ModelInput): Promise<ModelTurn> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set.");
  const base = process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com";
  const model = process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-5";
  const response = await fetch(`${base.replace(/\/$/, "")}/v1/messages`, {
    method: "POST",
    headers: {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 800,
      temperature: 0,
      messages: [{ role: "user", content: prompt(input) }],
    }),
  });
  if (!response.ok) {
    throw new Error(`Anthropic request failed with status ${response.status}.`);
  }
  const body = (await response.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const text = body.content?.find((part) => part.type === "text")?.text ?? "";
  return parseTurn(text);
}

export function createRealModel(kind: "openai" | "anthropic"): AgentModel {
  return {
    name: kind,
    choose: kind === "openai" ? chooseOpenAI : chooseAnthropic,
  };
}

export function selectModelKind(): "demo" | "openai" | "anthropic" {
  const requested = process.env.AGENT_MODEL;
  if (requested === "demo") return "demo";
  if (requested === "openai") return "openai";
  if (requested === "anthropic") return "anthropic";
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  return "demo";
}
