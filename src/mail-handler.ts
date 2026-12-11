import fs from "node:fs/promises";
import path from "node:path";
import { processEmail, subjectOf } from "./handler.ts";
import type { LoopResult } from "./types.ts";

export type MailCategory = "reply" | "notice" | "receipt" | "bug" | "other" | "spam";
export type MailImportance = "important" | "normal" | "low";

export type HandledMail = {
  stopReason: string;
  draftReply: string | null;
  runDir: string;
  category: MailCategory;
  importance: MailImportance;
  suggestion: string;
  summary: string;
  action: string;
  notePath: string;
  replySent: false;
};

export type MailCompleter = (prompt: string) => Promise<string>;

type ParsedMail = {
  from: string;
  subject: string;
  body: string;
};

function field(email: string, name: string): string {
  const line = email.split("\n").find((entry) => entry.toLowerCase().startsWith(`${name}:`));
  return line ? line.slice(line.indexOf(":") + 1).trim() : "";
}

export function parseMail(email: string): ParsedMail {
  const split = email.indexOf("\n\n");
  const body = split >= 0 ? email.slice(split + 2).trim() : email.trim();
  return {
    from: field(email, "from"),
    subject: subjectOf(email) || field(email, "subject"),
    body,
  };
}

export function looksLikeBugFix(email: string): boolean {
  const text = email.toLowerCase();
  const asksFix = /\b(fix|bug|defect)\b/.test(text) || email.includes("修复") || email.includes("缺陷");
  const asksReply = /\breply\b/.test(text) || email.includes("回复");
  return asksFix && asksReply;
}

function usesChinese(email: string): boolean {
  return /[\u4e00-\u9fff]/.test(email);
}

export function looksLikeSpam(email: string): boolean {
  const text = email.toLowerCase();
  if (
    /(you have won|claim your prize|lottery winner|crypto giveaway|nigerian prince|wire the funds|\bviagra\b|代开发票|恭喜中奖|博彩平台)/.test(
      text,
    )
  ) {
    return true;
  }
  return /verify your password|confirm your password|验证您的密码/.test(text) && /https?:\/\//.test(text);
}

function importanceOf(email: string, category: MailCategory): MailImportance {
  if (category === "spam" || category === "notice") return "low";
  if (category === "bug" || category === "reply") return "important";
  const text = email.toLowerCase();
  if (/urgent|asap|deadline|interview|contract|重要|紧急|截止|面试|合同|尽快/.test(text)) return "important";
  return "normal";
}

function suggestionOf(category: MailCategory, importance: MailImportance): string {
  if (category === "spam") return "这是垃圾邮件。开启清理后会移到已删除邮件，可以从那里恢复。";
  if (importance === "important" && category === "reply") return "建议先看这封。确认草稿后再回复，邮件不会自动发出。";
  if (importance === "important") return "建议优先处理这封邮件。";
  if (category === "receipt") return "核对金额和日期后，可以归档。";
  if (category === "notice") return "可以稍后查看，不必回复。";
  if (category === "bug") return "已按缺陷报告处理，并留下回复草稿，需要你确认。";
  return "看过摘要后，再决定是否回复。";
}

function isNotice(mail: ParsedMail): boolean {
  const from = mail.from.toLowerCase();
  const text = `${mail.subject}\n${mail.body}`.toLowerCase();
  if (/(no-?reply|do-?not-?reply|donotreply|notifications?@|mailer-daemon)/.test(from)) return true;
  if (/\b(unsubscribe|newsletter|验证码|verification code)\b/.test(text) || text.includes("退订")) return true;
  return false;
}

function isReceipt(mail: ParsedMail): boolean {
  const text = `${mail.subject}\n${mail.body}`.toLowerCase();
  return /\b(receipt|invoice|payment received|order confirmation)\b/.test(text) || /发票|收据|付款成功|订单确认/.test(text);
}

function asksForReply(mail: ParsedMail): boolean {
  const text = `${mail.subject}\n${mail.body}`;
  if (/[?？]/.test(text)) return true;
  return /\b(please|reply|could you|can you|would you)\b/i.test(text) || /请|回复|能否|可以吗|麻烦/.test(text);
}

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 180 ? `${flat.slice(0, 180)}…` : flat;
}

function withAdvice(
  email: string,
  handled: { category: MailCategory; summary: string; action: string; draftReply: string | null },
): Omit<HandledMail, "runDir" | "notePath" | "replySent" | "stopReason"> {
  const importance = importanceOf(email, handled.category);
  return { ...handled, importance, suggestion: suggestionOf(handled.category, importance) };
}

export function handleWithRules(email: string): Omit<HandledMail, "runDir" | "notePath" | "replySent" | "stopReason"> {
  const mail = parseMail(email);
  const chinese = usesChinese(email);
  const subject = mail.subject || (chinese ? "（无主题）" : "(no subject)");

  if (looksLikeSpam(email)) {
    return withAdvice(email, {
      category: "spam",
      summary: chinese ? `垃圾邮件：${subject}。${excerpt(mail.body)}` : `Spam: ${subject}. ${excerpt(mail.body)}`,
      action: "已识别为垃圾邮件。",
      draftReply: null,
    });
  }

  if (isNotice(mail)) {
    return withAdvice(email, {
      category: "notice",
      summary: chinese ? `通知类邮件：${subject}。${excerpt(mail.body)}` : `Notice: ${subject}. ${excerpt(mail.body)}`,
      action: chinese ? "无需回复。已记录摘要。" : "No reply needed. The summary was saved.",
      draftReply: null,
    });
  }

  if (isReceipt(mail) && !asksForReply(mail)) {
    return withAdvice(email, {
      category: "receipt",
      summary: chinese ? `账单或回执：${subject}。${excerpt(mail.body)}` : `Receipt: ${subject}. ${excerpt(mail.body)}`,
      action: chinese ? "无需回复。已记录摘要。" : "No reply needed. The summary was saved.",
      draftReply: null,
    });
  }

  if (!asksForReply(mail)) {
    return withAdvice(email, {
      category: "other",
      summary: chinese ? `已读邮件：${subject}。${excerpt(mail.body)}` : `Read mail: ${subject}. ${excerpt(mail.body)}`,
      action: chinese ? "来信没有要求回复。已记录摘要，等待你决定。" : "The message does not ask for a reply. The summary was saved for you to decide.",
      draftReply: null,
    });
  }

  const draft = chinese
    ? [
        "您好，",
        "",
        `已收到关于「${subject}」的邮件。`,
        "",
        "来信要点：",
        excerpt(mail.body) || "（正文为空）",
        "",
        "这是根据来信整理的回复草稿，尚未发送，需要你确认后才会发出。",
      ].join("\n")
    : [
        "Hello,",
        "",
        `I received your message about "${subject}".`,
        "",
        "What the message says:",
        excerpt(mail.body) || "(empty body)",
        "",
        "This draft has not been sent. It stays here until you confirm it.",
      ].join("\n");

  return withAdvice(email, {
    category: "reply",
    summary: chinese ? `需要回复：${subject}。${excerpt(mail.body)}` : `Needs a reply: ${subject}. ${excerpt(mail.body)}`,
    action: chinese ? "已起草回复，等待你确认。邮件没有发出。" : "A reply was drafted for you to confirm. Nothing was sent.",
    draftReply: draft,
  });
}

function mailPrompt(email: string): string {
  return [
    "You help process one email for the mailbox owner.",
    "Do not send mail. Do not invent facts that are not in the email.",
    "Return JSON only:",
    '{"category":"reply|notice|receipt|other","importance":"important|normal|low","summary":"...","suggestion":"...","action":"...","draft":"..."}',
    "Mark mail important when it asks for a reply, has a deadline, or needs a decision.",
    "Give one handling suggestion. Do not mark ordinary mail as spam.",
    "Use null for draft when a reply is not needed.",
    "Write summary, suggestion, action, and draft in the language of the email.",
    "A draft must say it has not been sent.",
    "Email:",
    email,
  ].join("\n");
}

function parseModelHandling(text: string): ReturnType<typeof handleWithRules> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  const parsed = JSON.parse(text.slice(start, end + 1)) as {
    category?: unknown;
    importance?: unknown;
    summary?: unknown;
    suggestion?: unknown;
    action?: unknown;
    draft?: unknown;
  };
  const category = parsed.category;
  if (category !== "reply" && category !== "notice" && category !== "receipt" && category !== "other") return null;
  if (typeof parsed.summary !== "string" || typeof parsed.action !== "string") return null;
  const draft = typeof parsed.draft === "string" && parsed.draft.trim() ? parsed.draft.trim() : null;
  const importance =
    parsed.importance === "important" || parsed.importance === "normal" || parsed.importance === "low"
      ? parsed.importance
      : category === "reply"
        ? "important"
        : category === "notice"
          ? "low"
          : "normal";
  const suggestion =
    typeof parsed.suggestion === "string" && parsed.suggestion.trim()
      ? parsed.suggestion.trim().slice(0, 300)
      : suggestionOf(category, importance);
  return {
    category,
    importance,
    suggestion,
    summary: parsed.summary.trim().slice(0, 500),
    action: parsed.action.trim().slice(0, 300),
    draftReply: draft,
  };
}

async function completeOpenAI(prompt: string): Promise<string> {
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
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!response.ok) throw new Error(`OpenAI request failed with status ${response.status}.`);
  const body = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return body.choices?.[0]?.message?.content ?? "";
}

async function completeAnthropic(prompt: string): Promise<string> {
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
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!response.ok) throw new Error(`Anthropic request failed with status ${response.status}.`);
  const body = (await response.json()) as { content?: Array<{ type?: string; text?: string }> };
  return body.content?.find((part) => part.type === "text")?.text ?? "";
}

export function mailModelAvailable(): boolean {
  if (process.env.AGENT_MODEL === "demo") return false;
  if (process.env.AGENT_MODEL === "openai") return Boolean(process.env.OPENAI_API_KEY);
  if (process.env.AGENT_MODEL === "anthropic") return Boolean(process.env.ANTHROPIC_API_KEY);
  return Boolean(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY);
}

async function completeMail(prompt: string): Promise<string> {
  if (process.env.AGENT_MODEL === "anthropic" || (!process.env.OPENAI_API_KEY && process.env.ANTHROPIC_API_KEY)) {
    return completeAnthropic(prompt);
  }
  return completeOpenAI(prompt);
}

function fromLoop(result: LoopResult, email: string): Omit<HandledMail, "notePath"> {
  const mail = parseMail(email);
  return {
    stopReason: result.stopReason,
    draftReply: result.draftReply,
    runDir: result.runDir,
    category: "bug",
    importance: "important",
    suggestion: suggestionOf("bug", "important"),
    summary: `Bug report: ${mail.subject || "(no subject)"}. ${excerpt(mail.body)}`,
    action: result.draftReply
      ? "The reported bug was handled and a reply was drafted. Nothing was sent."
      : `The bug report stopped at ${result.stopReason}. Nothing was sent.`,
    replySent: false,
  };
}

async function writeHandling(runDir: string, handled: Omit<HandledMail, "runDir" | "notePath">): Promise<string> {
  await fs.mkdir(runDir, { recursive: true });
  const notePath = path.join(runDir, "handling.txt");
  const note = [
    `Category: ${handled.category}`,
    `Importance: ${handled.importance}`,
    `Suggestion: ${handled.suggestion}`,
    `Summary: ${handled.summary}`,
    `Action: ${handled.action}`,
    `Reply sent: false`,
    "",
    handled.draftReply ?? "(no draft)",
    "",
  ].join("\n");
  await fs.writeFile(notePath, note, "utf8");
  await fs.writeFile(
    path.join(runDir, "handling.json"),
    `${JSON.stringify(
      {
        category: handled.category,
        importance: handled.importance,
        suggestion: handled.suggestion,
        summary: handled.summary,
        action: handled.action,
        stopReason: handled.stopReason,
        replySent: false,
        draftReply: handled.draftReply,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  if (handled.draftReply) {
    await fs.writeFile(path.join(runDir, "draft-reply.txt"), `${handled.draftReply}\n`, "utf8");
  }
  return notePath;
}

export async function handleMail(
  root: string,
  email: string,
  complete: MailCompleter | null = mailModelAvailable() ? completeMail : null,
): Promise<HandledMail> {
  if (looksLikeBugFix(email)) {
    const result = await processEmail(root, email);
    const mapped = fromLoop(result, email);
    const notePath = await writeHandling(result.runDir, mapped);
    return { ...mapped, notePath };
  }

  let handled = handleWithRules(email);
  let stopReason = "handled";
  if (complete && handled.category !== "spam") {
    try {
      const parsed = parseModelHandling(await complete(mailPrompt(email)));
      if (parsed) handled = parsed;
      else stopReason = "handled_with_rules";
    } catch {
      stopReason = "handled_with_rules";
    }
  }

  const stamp = new Date().toISOString().replaceAll(":", "-");
  const runDir = path.join(root, "runs", stamp);
  const record = { ...handled, stopReason, replySent: false as const };
  const notePath = await writeHandling(runDir, record);
  return { ...record, runDir, notePath };
}
