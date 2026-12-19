/**
 * dsh-serverchan-max-notify
 *
 * DeepSeek Harness (DSH) bundle plugin that sends ServerChan Max
 * (Server酱 Max / SCMax) notifications when:
 *   1. an agent turn ends (completed / error / blocked / max-tokens / aborted);
 *   2. a model request fails (agent/request-error, llm/retry, turn/end error),
 *      classified as rate-limit / auth / network / timeout / provider / ...;
 *   3. the agent needs the human: ask_user_question, exit_plan_mode plan
 *      review, approval/asked permission prompts, and direct
 *      user-questions/request prompts from other plugins.
 *
 * Notification delivery is fire-and-forget: it never throws into, blocks, or
 * otherwise changes the agent loop. The SendKey is read from the environment,
 * plugin config, or a key file — never from source code — and is redacted
 * from every notification and log line.
 *
 * Optional titlePrefix/titleSuffix config decorates every notification title
 * (empty by default, so a fresh install works unchanged), letting one
 * SendKey shared across several machines tell their notifications apart.
 *
 * The companion client half (client.js) adds a "Server酱通知" page under
 * Settings: the SendKey is stored in the credential store (never in config
 * files) and resolved per send, and the title affixes are saved through the
 * settings service — both take effect without editing YAML by hand.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import Schema from "@deepseek-ai/schemastery";

const execFileAsync = promisify(execFile);

export const name = "serverchan-max-notify";
export const inject = [];

const DEFAULT_REASONS = ["completed", "blocked", "error", "max-tokens", "aborted"];
const MAX_TITLE_CHARS = 100;
const MAX_TITLE_AFFIX_CHARS = 32;
const MAX_SHORT_CHARS = 200;
const MAX_DESP_BYTES = 30_000; // SCMax hard limit is 32 KB; stay below it.
const MAX_TAGS = 10;
const MAX_TAG_CHARS = 32;

/** Credential-store reference (env-style name) for the SendKey set from the settings page. */
export const SENDKEY_CREDENTIAL_REF = "SERVERCHAN_SENDKEY";
/** HTTP prefix of the settings-page routes (client page and host share this constant). */
export const SETTINGS_ROUTE_SEGMENT = "/serverchan-notify";
const SETTINGS_BODY_LIMIT = 16_384;
const SETTINGS_ENTRY_ID = "serverchan-max-notify";

/**
 * Plugin configuration. Cordis validates row config against this schema and
 * fills defaults before apply() runs (official DSH plugin-configuration
 * contract). apply() also normalizes defensively so direct programmatic use
 * without the loader behaves the same.
 */
export const Config = Schema.object({
  sendkey: Schema.string(),
  sendkeyFile: Schema.string(),
  disabled: Schema.boolean().default(false),
  reasons: Schema.array(String).default([...DEFAULT_REASONS]),
  notifyQuestions: Schema.boolean().default(true),
  notifyApprovals: Schema.boolean().default(true),
  notifyPlanReview: Schema.boolean().default(true),
  notifyRequestErrors: Schema.boolean().default(true),
  notifyRetryErrors: Schema.boolean().default(true),
  notifyToolErrors: Schema.boolean().default(false),
  notifySubagents: Schema.boolean().default(false),
  includeContext: Schema.boolean().default(true),
  includeReplyExcerpt: Schema.boolean().default(true),
  timeoutMs: Schema.number().default(10_000),
  maxRetries: Schema.number().default(2),
  retryOn429: Schema.boolean().default(false),
  maxResponseChars: Schema.number().default(8_000),
  errorDedupeSeconds: Schema.number().default(600),
  questionDedupeSeconds: Schema.number().default(120),
  tags: Schema.array(String).default(["DSH"]),
  // Multi-machine identification: "" (default) leaves titles untouched, so a
  // fresh install works as-is; set e.g. "[工作站]" per machine to tell apart
  // notifications arriving from several computers sharing one SendKey.
  // Marked volatile so DSH's settings.update() can persist and hot-apply
  // them from the settings page without restarting the plugin.
  titlePrefix: Schema.string().default("").volatile(),
  titleSuffix: Schema.string().default("").volatile(),
});

/** Unwrap a Cordis/Cosmokit Volatile<T> reference, or pass plain values through. */
function unwrapVolatile(value) {
  return value && typeof value === "object" && typeof value.get === "function" ? value.get() : value;
}

/** Collapse whitespace, trim, and cap a title prefix/suffix (code points). */
function cleanTitleAffix(value) {
  const raw = unwrapVolatile(value);
  if (typeof raw !== "string") return "";
  return Array.from(raw.replace(/\s+/g, " ").trim())
    .slice(0, MAX_TITLE_AFFIX_CHARS)
    .join("");
}

function clampNumber(value, fallback, min, max) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeConfig(config = {}) {
  const bool = (value, fallback) => (typeof value === "boolean" ? value : fallback);
  const titlePrefixSource = config.titlePrefix;
  const titleSuffixSource = config.titleSuffix;
  const isPrefixVolatile = Boolean(
    titlePrefixSource && typeof titlePrefixSource === "object" && typeof titlePrefixSource.get === "function",
  );
  const isSuffixVolatile = Boolean(
    titleSuffixSource && typeof titleSuffixSource === "object" && typeof titleSuffixSource.get === "function",
  );
  let fallbackPrefix = cleanTitleAffix(titlePrefixSource);
  let fallbackSuffix = cleanTitleAffix(titleSuffixSource);
  return {
    sendkey: typeof config.sendkey === "string" ? config.sendkey : undefined,
    sendkeyFile: typeof config.sendkeyFile === "string" ? config.sendkeyFile : undefined,
    disabled: bool(config.disabled, false),
    reasons: Array.isArray(config.reasons)
      ? config.reasons.filter((r) => typeof r === "string")
      : [...DEFAULT_REASONS],
    notifyQuestions: bool(config.notifyQuestions, true),
    notifyApprovals: bool(config.notifyApprovals, true),
    notifyPlanReview: bool(config.notifyPlanReview, true),
    notifyRequestErrors: bool(config.notifyRequestErrors, true),
    notifyRetryErrors: bool(config.notifyRetryErrors, true),
    notifyToolErrors: bool(config.notifyToolErrors, false),
    notifySubagents: bool(config.notifySubagents, false),
    includeContext: bool(config.includeContext, true),
    includeReplyExcerpt: bool(config.includeReplyExcerpt, true),
    timeoutMs: clampNumber(config.timeoutMs, 10_000, 1_000, 60_000),
    maxRetries: Math.floor(clampNumber(config.maxRetries, 2, 0, 5)),
    retryOn429: bool(config.retryOn429, false),
    maxResponseChars: Math.floor(clampNumber(config.maxResponseChars, 8_000, 0, 24_000)),
    errorDedupeSeconds: clampNumber(config.errorDedupeSeconds, 600, 0, 86_400),
    questionDedupeSeconds: clampNumber(config.questionDedupeSeconds, 120, 0, 3_600),
    tags: Array.isArray(config.tags)
      ? config.tags.filter((t) => typeof t === "string" && t.trim()).slice(0, MAX_TAGS)
      : ["DSH"],
    get titlePrefix() {
      return isPrefixVolatile ? cleanTitleAffix(titlePrefixSource.get()) : fallbackPrefix;
    },
    set titlePrefix(value) {
      if (!isPrefixVolatile) fallbackPrefix = cleanTitleAffix(value);
    },
    get titleSuffix() {
      return isSuffixVolatile ? cleanTitleAffix(titleSuffixSource.get()) : fallbackSuffix;
    },
    set titleSuffix(value) {
      if (!isSuffixVolatile) fallbackSuffix = cleanTitleAffix(value);
    },
    // Test-only injection points; not part of the Cordis schema.
    credentialsImpl:
      config.credentialsImpl && typeof config.credentialsImpl.resolve === "function"
        ? config.credentialsImpl
        : undefined,
    fetchImpl: typeof config.fetchImpl === "function" ? config.fetchImpl : undefined,
    sleepImpl: typeof config.sleepImpl === "function" ? config.sleepImpl : undefined,
    nowImpl: typeof config.nowImpl === "function" ? config.nowImpl : undefined,
  };
}

/* ------------------------------------------------------------------ */
/* SendKey resolution                                                  */
/* ------------------------------------------------------------------ */

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), ".dsh");
}

function readKeyFile(file) {
  if (!file || typeof file !== "string") return "";
  const expanded = file.startsWith("~/") ? join(homedir(), file.slice(2)) : file;
  try {
    if (!existsSync(expanded)) return "";
    return readFileSync(expanded, "utf-8").trim();
  } catch {
    return "";
  }
}

/**
 * First non-empty wins: SERVERCHAN_SENDKEY env, inline config.sendkey,
 * SERVERCHAN_SENDKEY_FILE env, config.sendkeyFile, then the default
 * $DSH_HOME/secrets/serverchan_sendkey file.
 */
export function loadSendkey(config = {}) {
  const candidates = [
    process.env.SERVERCHAN_SENDKEY,
    typeof config.sendkey === "string" ? config.sendkey.trim() : "",
    readKeyFile(process.env.SERVERCHAN_SENDKEY_FILE),
    readKeyFile(config.sendkeyFile),
    readKeyFile(join(dshHome(), "secrets", "serverchan_sendkey")),
  ];
  for (const candidate of candidates) {
    if (candidate && String(candidate).trim()) return String(candidate).trim();
  }
  return "";
}

/**
 * ServerChan Max keys look like `scx-<uid>-<24-char base62>` (case
 * sensitive). Returns the numeric uid, or null for anything else — legacy
 * ServerChan3/Turbo keys are rejected loudly instead of being sent to the
 * wrong endpoint.
 */
export function parseMaxSendkey(sendkey) {
  if (typeof sendkey !== "string") return null;
  const match = /^scx-(\d+)-([A-Za-z0-9]{24})$/.exec(sendkey.trim());
  return match ? { uid: match[1] } : null;
}

export function maxSendUrl(sendkey) {
  const parsed = parseMaxSendkey(sendkey);
  return parsed ? `https://${parsed.uid}.max.ft07.com/v1/send` : null;
}

/* ------------------------------------------------------------------ */
/* Redaction and text shaping                                          */
/* ------------------------------------------------------------------ */

const SECRET_PATTERNS = [
  [/\bscx-\d+-[A-Za-z0-9]{8,}\b/g, "scx-<redacted>"],
  [/\bsctp\d+t[A-Za-z0-9_-]+\b/g, "sctp<redacted>"],
  [/\bSCT[A-Za-z0-9_-]{8,}\b/g, "SCT<redacted>"],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{8,}\b/g, "sk-<redacted>"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer <redacted>"],
  [
    /\b(api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret|sendkey|authorization)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    "$1$2<redacted>",
  ],
];

/** Strip anything that looks like a credential from outbound text. */
export function redactSecrets(text, knownSecret = "") {
  let out = typeof text === "string" ? text : String(text ?? "");
  if (knownSecret && out.includes(knownSecret)) {
    out = out.split(knownSecret).join("<redacted>");
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function truncateChars(text, maxChars) {
  const value = String(text ?? "");
  if (value.length <= maxChars) return value;
  if (maxChars <= 1) return value.slice(0, maxChars);
  return `${value.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Decorate a notification title with the optional configured prefix/suffix
 * (for telling apart machines that share one SendKey). Empty affixes are a
 * no-op, so unconfigured installs keep their original titles. Joins with a
 * single space and guarantees the result fits the SCMax title limit by
 * truncating the core title, never the affixes.
 */
export function applyTitleAffixes(title, affixes = {}) {
  const core = String(title ?? "").replace(/\s+/g, " ").trim() || "DSH 通知";
  const prefix = cleanTitleAffix(affixes?.titlePrefix);
  const suffix = cleanTitleAffix(affixes?.titleSuffix);
  if (!prefix && !suffix) return truncateChars(core, MAX_TITLE_CHARS);
  const head = prefix ? `${prefix} ` : "";
  const tail = suffix ? ` ${suffix}` : "";
  const budget = MAX_TITLE_CHARS - head.length - tail.length;
  return `${head}${budget >= 1 ? truncateChars(core, budget) : ""}${tail}`;
}

function truncateUtf8Bytes(text, maxBytes) {
  const value = String(text ?? "");
  if (Buffer.byteLength(value, "utf-8") <= maxBytes) return value;
  const suffix = "\n\n> 内容过长，已截断";
  const budget = maxBytes - Buffer.byteLength(suffix, "utf-8");
  let out = value;
  // Binary-search the longest prefix that fits; slicing by code unit can
  // split a surrogate pair, so drop a trailing lone surrogate afterwards.
  let lo = 0;
  let hi = value.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(value.slice(0, mid), "utf-8") <= budget) lo = mid;
    else hi = mid - 1;
  }
  out = value.slice(0, lo);
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);
  return `${out.trimEnd()}${suffix}`;
}

function normalizeTags(tags) {
  const seen = new Set();
  const out = [];
  for (const tag of Array.isArray(tags) ? tags : []) {
    const value = truncateChars(String(tag).trim(), MAX_TAG_CHARS);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* ServerChan Max sender                                               */
/* ------------------------------------------------------------------ */

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue, nowMs) {
  if (!headerValue) return null;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(headerValue);
  if (Number.isFinite(at)) return Math.max(0, at - nowMs);
  return null;
}

/**
 * Send one SCMax message via POST /v1/send with Bearer auth (the key never
 * appears in the URL). Retries only transient failures (network / 5xx, and
 * 429 only when retryOn429 is set and Retry-After is short); 400/401/403 are
 * never retried. Never throws: resolves { ok, status?, code?, requestId?,
 * messageId?, error? } with all text redacted.
 */
export async function sendMaxMessage(sendkey, message, options = {}) {
  const url = maxSendUrl(sendkey);
  if (!url) {
    return { ok: false, error: "Key 不是 Server酱 Max 格式（scx-<uid>-<24位>）" };
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const now = options.nowImpl ?? Date.now;
  const timeoutMs = clampNumber(options.timeoutMs, 10_000, 1_000, 60_000);
  const maxRetries = Math.floor(clampNumber(options.maxRetries, 2, 0, 5));

  // Title affixes (multi-machine identification) live in the normalized
  // plugin config passed via options; redact them like any outbound text.
  // Empty affixes keep the title exactly as before.
  const title = applyTitleAffixes(message.title, {
    titlePrefix: redactSecrets(String(options.titlePrefix ?? ""), sendkey),
    titleSuffix: redactSecrets(String(options.titleSuffix ?? ""), sendkey),
  });
  const payload = {
    title,
    desp: truncateUtf8Bytes(redactSecrets(message.desp ?? "", sendkey), MAX_DESP_BYTES),
  };
  if (message.short) payload.short = truncateChars(redactSecrets(message.short, sendkey), MAX_SHORT_CHARS);
  const tags = normalizeTags(message.tags);
  if (tags.length) payload.tags = tags;

  let last = { ok: false, error: "未发送" };
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${sendkey}`,
          "Content-Type": "application/json",
          "User-Agent": "dsh-serverchan-max-notify/0.1.7",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const requestId = response.headers?.get?.("x-request-id") ?? undefined;
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (response.status === 200 && (body?.pushid || body?.message_id)) {
        return { ok: true, status: 200, requestId, messageId: String(body.message_id ?? body.pushid) };
      }
      const code =
        typeof body?.code === "string" ? body.code : typeof body?.error === "string" ? body.error : undefined;
      last = {
        ok: false,
        status: response.status,
        code,
        requestId,
        error: redactSecrets(
          `Server酱 Max 返回 HTTP ${response.status}${code ? ` (${code})` : ""}`,
          sendkey,
        ),
      };
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("retry-after"), now());
      const retryable =
        response.status >= 500 ||
        (response.status === 429 && options.retryOn429 === true && (retryAfterMs ?? 0) <= 30_000);
      if (!retryable || attempt === maxRetries) return last;
      await sleep(Math.min(retryAfterMs ?? 500 * 2 ** attempt, 30_000));
    } catch (error) {
      last = {
        ok: false,
        error: redactSecrets(error instanceof Error ? error.message : String(error), sendkey),
      };
      if (attempt === maxRetries) return last;
      await sleep(500 * 2 ** attempt);
    }
  }
  return last;
}

/* ------------------------------------------------------------------ */
/* Error classification                                                */
/* ------------------------------------------------------------------ */

const ERROR_CATEGORIES = {
  "rate-limit": {
    label: "速率超限（429 / rate limit）",
    advice: "稍等片刻再重试；免费模型额度紧张时可切换模型或降低并发，必要时查看服务商的 Retry-After / 额度页面。",
  },
  quota: {
    label: "额度 / 余额不足",
    advice: "检查该模型服务商账户的余额与免费额度，充值或切换到有额度的模型后再继续。",
  },
  auth: {
    label: "API 密钥 / 鉴权错误（401/403）",
    advice: "检查 DSH 中该服务商的 API key 是否填错、过期、被撤销，或该 key 是否有权访问所选模型；不要把密钥发到聊天或通知里。",
  },
  timeout: {
    label: "请求超时",
    advice: "多为网络或服务商响应过慢；检查网络/代理后重试，频繁出现时换模型或服务商。",
  },
  network: {
    label: "网络连接错误",
    advice: "检查本机网络、DNS 与代理设置，确认能访问该模型服务商的 API 域名后重试。",
  },
  provider: {
    label: "模型服务商错误（5xx）",
    advice: "服务商侧故障的可能性较大；稍后重试，或临时切换其他模型/服务商。",
  },
  "context-window": {
    label: "上下文超限",
    advice: "对话或单次输入太长；压缩/新建会话，或减少一次喂入的文件内容后重试。",
  },
  "empty-response": {
    label: "模型空响应",
    advice: "模型没有产出内容；直接重试一次，频繁出现时换模型。",
  },
  aborted: {
    label: "请求被中止",
    advice: "通常是手动取消或上层中止；如非本人操作，检查是否有其他进程/钩子在取消回合。",
  },
  blocked: {
    label: "回合被阻塞",
    advice: "输入在进入模型前被拒绝（预处理/策略）；回到 DSH 查看阻塞原因。",
  },
  "max-tokens": {
    label: "超出输出上限",
    advice: "回复被输出上限截断；让 agent 分段输出，或调高该模型的 max tokens 设置。",
  },
  tool: {
    label: "工具执行错误",
    advice: "回到 DSH 查看该工具的完整报错；常见原因是命令失败、路径不存在或权限不足。",
  },
  unknown: {
    label: "未知错误",
    advice: "回到 DSH 查看回合详情与日志；把错误码和发生时间提供给维护者可加速定位。",
  },
};

/**
 * Classify a DSH LlmFailure ({ message, code, status?, providerRetryAfterMs?,
 * requestId? }) or any error-shaped value into a stable category with a
 * human label and a suggested next step. Pure and total: never throws.
 */
export function classifyError(failure) {
  const message = typeof failure?.message === "string" ? failure.message : "";
  const code = typeof failure?.code === "string" ? failure.code : "";
  const status = typeof failure?.status === "number" ? failure.status : undefined;
  const haystack = `${code} ${message}`.toLowerCase();

  let category = "unknown";
  if (status === 429 || /rate[_ -]?limit|too many requests|throttl/.test(haystack)) {
    category = "rate-limit";
  } else if (
    status === 402 ||
    /insufficient[_ ]?(quota|balance|credit)|quota exceeded|billing|payment required|余额不足|额度不足/.test(haystack)
  ) {
    category = "quota";
  } else if (
    status === 401 ||
    status === 403 ||
    /invalid[_ ]?api[_ ]?key|unauthorized|authentication|auth[_ ]?error|permission denied|forbidden|密钥/.test(haystack)
  ) {
    category = "auth";
  } else if (/context[_ ]?(window|length)|too long|maximum context/.test(haystack)) {
    category = "context-window";
  } else if (/empty[_ ]?response|empty completion/.test(haystack)) {
    category = "empty-response";
  } else if (status === 408 || /timeout|timed out|deadline exceeded|etimedout/.test(haystack)) {
    category = "timeout";
  } else if (
    /econnreset|econnrefused|enotfound|eai_again|network|fetch failed|socket|dns|connection (reset|closed|refused)/.test(
      haystack,
    )
  ) {
    category = "network";
  } else if (typeof status === "number" && status >= 500) {
    category = "provider";
  } else if (/abort|cancel/.test(haystack)) {
    category = "aborted";
  }

  const meta = ERROR_CATEGORIES[category];
  return {
    category,
    label: meta.label,
    advice: meta.advice,
    code: code || undefined,
    status,
    message: truncateChars(message, 1_000),
    providerRetryAfterMs:
      typeof failure?.providerRetryAfterMs === "number" ? failure.providerRetryAfterMs : undefined,
    requestId: typeof failure?.requestId === "string" ? failure.requestId : undefined,
  };
}

/** Pull an error-shaped value out of an event payload, defensively. */
function extractFailure(data) {
  if (!data || typeof data !== "object") return { message: "", code: "" };
  const candidates = [data.failure, data.error, data.reason?.error, data];
  for (const candidate of candidates) {
    if (candidate && typeof candidate === "object" && (candidate.message || candidate.code || candidate.status)) {
      return {
        message: typeof candidate.message === "string" ? candidate.message : "",
        code: typeof candidate.code === "string" ? candidate.code : "",
        status: typeof candidate.status === "number" ? candidate.status : undefined,
        providerRetryAfterMs: candidate.providerRetryAfterMs,
        requestId: candidate.requestId,
      };
    }
  }
  if (typeof data.error === "string") return { message: data.error, code: "" };
  return { message: "", code: "" };
}

/* ------------------------------------------------------------------ */
/* Session context (all reads are defensive and non-throwing)          */
/* ------------------------------------------------------------------ */

function sessionEvents(session) {
  try {
    if (typeof session?.snapshotEvents === "function") return session.snapshotEvents() ?? [];
    if (Array.isArray(session?.events)) return session.events;
  } catch {
    /* fall through to empty log */
  }
  return [];
}

function sessionTitle(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.type !== "session/title") continue;
    const title = events[i].data?.title;
    if (typeof title === "string" && title.trim()) return title.trim();
  }
  return "DeepSeek Harness 任务";
}

function modelLabel(session, events) {
  try {
    const config = session?.requestHeader?.()?.config;
    if (config?.provider && config?.model) return `${config.provider} / ${config.model}`;
  } catch {
    /* try the event log next */
  }
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type === "request/context" && event.data?.provider && event.data?.model) {
      return `${event.data.provider} / ${event.data.model}`;
    }
    if (event?.type === "request/header") {
      const config = event.data?.header?.config;
      if (config?.provider && config?.model) return `${config.provider} / ${config.model}`;
    }
  }
  return "未知模型";
}

function lastAssistantText(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type !== "assistant/message") continue;
    const parts = [];
    for (const block of event.data?.message?.content ?? []) {
      if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
        parts.push(block.text);
      }
    }
    if (parts.length) return parts.join("\n\n");
  }
  return "";
}

function approvalPolicyIsNever(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.type === "approval/policy") return events[i].data?.policy === "never";
  }
  return false;
}

function findToolCall(events, callId) {
  if (!callId) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type === "tool/call" && String(event.data?.callId) === String(callId)) return event;
  }
  return null;
}

async function gitBranch(cwd) {
  if (!cwd) return "";
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, "branch", "--show-current"], {
      timeout: 2_000,
    });
    return stdout.trim();
  } catch {
    return "";
  }
}

async function contextLines(session, events, options, sendkey) {
  if (!options.includeContext) return [];
  const cwd = typeof session?.header?.cwd === "string" ? session.header.cwd : "";
  const branch = await gitBranch(cwd);
  const lines = [
    `- **对话标题**：${redactSecrets(sessionTitle(events), sendkey)}`,
    `- **模型**：${redactSecrets(modelLabel(session, events), sendkey)}`,
  ];
  if (cwd) lines.push(`- **项目目录**：\`${redactSecrets(cwd, sendkey)}\``);
  if (branch) lines.push(`- **Git 分支**：\`${redactSecrets(branch, sendkey)}\``);
  lines.push(`- **会话 ID**：\`${String(session?.id ?? "未知")}\``);
  return lines;
}

function isSubagentSession(session) {
  const depth = session?.header?.delegationDepth;
  return typeof depth === "number" && depth > 0;
}

function formatTime(epochMs, nowMs) {
  const at = typeof epochMs === "number" && Number.isFinite(epochMs) ? epochMs : nowMs;
  return new Date(at).toISOString();
}

/* ------------------------------------------------------------------ */
/* Dedupe / rate limiting                                              */
/* ------------------------------------------------------------------ */

class Deduper {
  constructor(nowImpl) {
    this.now = nowImpl ?? Date.now;
    this.seen = new Map();
  }

  /** True when this key was already accepted inside the window. */
  isDuplicate(key, windowSeconds) {
    if (!key || windowSeconds <= 0) return false;
    const nowMs = this.now();
    const last = this.seen.get(key);
    if (last !== undefined && nowMs - last < windowSeconds * 1000) return true;
    this.seen.set(key, nowMs);
    if (this.seen.size > 500) {
      for (const [k, at] of this.seen) {
        if (nowMs - at >= windowSeconds * 1000) this.seen.delete(k);
      }
    }
    return false;
  }
}

function stableKey(parts) {
  return parts.map((p) => String(p ?? "")).join("|").slice(0, 500);
}

/* ------------------------------------------------------------------ */
/* Notification assembly                                               */
/* ------------------------------------------------------------------ */

const REASON_LABELS = {
  completed: "完成",
  blocked: "阻塞",
  error: "出错",
  "max-tokens": "超出输出上限",
  aborted: "中断",
};

function errorSection(classified, sendkey) {
  const lines = [
    "## 错误详情",
    `- **错误类别**：${classified.label}`,
  ];
  if (classified.status) lines.push(`- **HTTP 状态**：${classified.status}`);
  if (classified.code) lines.push(`- **错误码**：\`${redactSecrets(classified.code, sendkey)}\``);
  if (classified.message) {
    lines.push(`- **原因摘要**：${redactSecrets(classified.message, sendkey)}`);
  }
  if (classified.providerRetryAfterMs) {
    lines.push(`- **服务商建议等待**：约 ${Math.ceil(classified.providerRetryAfterMs / 1000)} 秒`);
  }
  if (classified.requestId) {
    lines.push(`- **服务商请求 ID**：\`${redactSecrets(classified.requestId, sendkey)}\``);
  }
  lines.push(`- **建议处理**：${classified.advice}`);
  return lines;
}

function renderQuestions(questions, sendkey) {
  const blocks = [];
  questions.forEach((question, index) => {
    if (!question || typeof question !== "object") return;
    const header = typeof question.header === "string" ? question.header.trim() : "";
    const text = typeof question.question === "string" ? question.question.trim() : "";
    const detail = typeof question.detail === "string" ? question.detail.trim() : "";
    const lines = [`### ${index + 1}. ${redactSecrets(header || text || "未命名问题", sendkey)}`];
    if (header && text) lines.push(redactSecrets(text, sendkey));
    if (detail) lines.push(truncateChars(redactSecrets(detail, sendkey), 2_000));
    for (const option of Array.isArray(question.options) ? question.options : []) {
      const label = typeof option?.label === "string" ? option.label.trim() : "";
      if (!label) continue;
      const description =
        typeof option.description === "string" && option.description.trim()
          ? ` — ${option.description.trim()}`
          : "";
      lines.push(`- ${redactSecrets(label + description, sendkey)}`);
    }
    if (question.multiSelect === true || question.multi_select === true) {
      lines.push("> 该问题可多选，也可以填写自定义答案");
    } else if (!Array.isArray(question.options) || question.options.length === 0) {
      lines.push("> 需要你填写文字回答");
    }
    const intentKind = question.intent?.kind;
    if (intentKind === "approval") lines.push("> 这是一个权限确认：批准或拒绝后 agent 才会继续");
    if (intentKind === "plan-review") lines.push("> 这是一个计划评审：批准后 agent 将按计划执行");
    blocks.push(lines.join("\n"));
  });
  return blocks.join("\n\n");
}

function parseToolArguments(event) {
  const raw = event?.data?.arguments;
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Plugin                                                              */
/* ------------------------------------------------------------------ */

/**
 * Create the notifier bound to a Cordis context. Exported for tests; the
 * loader entry point is apply() below.
 */
export function createNotifier(ctx, rawConfig = {}) {
  const options = normalizeConfig(rawConfig);
  const now = options.nowImpl ?? Date.now;
  const deduper = new Deduper(now);
  // Mutable: the credential store (settings page) can supply/rotate the key
  // after startup; refreshSendkey() re-resolves per send (no restart needed).
  let sendkey = loadSendkey(options);
  let queue = Promise.resolve();
  let queued = 0;

  function credentialService() {
    if (options.credentialsImpl) return options.credentialsImpl;
    try {
      return typeof ctx?.get === "function" ? ctx.get("credentials") : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Resolve the effective SendKey: credential store first (the value saved
   * from the settings page outranks ambient fallbacks), then the classic
   * env / config / key-file chain. Per-operation read, per credentials
   * doctrine; never throws.
   */
  async function refreshSendkey() {
    try {
      const creds = credentialService();
      if (creds && typeof creds.resolve === "function") {
        const hit = await creds.resolve(SENDKEY_CREDENTIAL_REF);
        if (hit && typeof hit.value === "string" && hit.value) {
          sendkey = hit.value;
          return sendkey;
        }
      }
    } catch {
      /* fall through to env/config/file */
    }
    sendkey = loadSendkey(options);
    return sendkey;
  }
  void refreshSendkey();

  const logger = ctx?.logger ?? console;
  const logWarn = (msg) => {
    try {
      logger.warn?.(redactSecrets(msg, sendkey));
    } catch {
      /* logging must never throw */
    }
  };

  function enqueue(message, dedupeKey, dedupeSeconds) {
    if (dedupeKey && deduper.isDuplicate(dedupeKey, dedupeSeconds)) return;
    if (queued >= 50) {
      logWarn("serverchan-max-notify: 通知队列已满，丢弃一条通知");
      return;
    }
    queued += 1;
    queue = queue
      .then(async () => {
        const key = await refreshSendkey();
        if (!key) return; // not configured anywhere yet; settings page can fix this live
        const result = await sendMaxMessage(key, message, options);
        if (!result.ok) {
          logWarn(
            `serverchan-max-notify: 通知发送失败：${result.error ?? "未知原因"}` +
              `${result.requestId ? ` (X-Request-ID: ${result.requestId})` : ""}`,
          );
        }
      })
      .catch((error) => {
        logWarn(
          `serverchan-max-notify: 通知发送异常：${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        queued -= 1;
      });
  }

  async function notifyTurnEnd(session, event) {
    const reason = event.data?.reason ?? {};
    const kind = typeof reason.kind === "string" ? reason.kind : "unknown";
    if (!options.reasons.includes(kind)) return;
    const events = sessionEvents(session);
    const title = sessionTitle(events);
    const at = formatTime(event.time, now());

    if (kind === "error") {
      const classified = classifyError(extractFailure(reason));
      const key = stableKey(["error", session?.id, classified.category, classified.code, classified.status]);
      const lines = [
        ...(await contextLines(session, events, options, sendkey)),
        `- **回合状态**：出错`,
        `- **发生时间**：${at}`,
        "",
        ...errorSection(classified, sendkey),
      ];
      enqueue(
        {
          title: `DSH 出错：${classified.label}`,
          short: `${title} · ${classified.label}`,
          desp: lines.join("\n"),
          tags: [...options.tags, "错误"],
        },
        key,
        options.errorDedupeSeconds,
      );
      return;
    }

    const label = REASON_LABELS[kind] ?? kind;
    const lines = [
      ...(await contextLines(session, events, options, sendkey)),
      `- **回合状态**：${label}`,
      `- **完成时间**：${at}`,
    ];
    if (kind === "blocked" || kind === "max-tokens") {
      const meta = ERROR_CATEGORIES[kind];
      lines.push("", `- **说明**：${meta.label}`, `- **建议处理**：${meta.advice}`);
    }
    if (options.includeReplyExcerpt && options.maxResponseChars > 0) {
      const reply = lastAssistantText(events);
      lines.push(
        "",
        "---",
        "## DSH 最新回复",
        reply
          ? truncateChars(redactSecrets(reply, sendkey), options.maxResponseChars)
          : `（本次回合未产生文本回复：${label}）`,
      );
    }
    enqueue(
      {
        title: `DSH ${label}：${title}`,
        short: `${title} · 回合${label}`,
        desp: lines.join("\n"),
        tags: [...options.tags, kind === "completed" ? "完成" : "提醒"],
      },
      stableKey(["turn-end", session?.id, event.data?.turn, kind]),
      Math.max(options.questionDedupeSeconds, 5),
    );
  }

  async function notifyModelError(session, failure, source, extra = {}) {
    const classified = classifyError(failure);
    if (classified.category === "aborted") return; // user cancellation is not an alert
    const events = session ? sessionEvents(session) : [];
    const title = session ? sessionTitle(events) : "DeepSeek Harness 任务";
    const lines = [
      ...(session ? await contextLines(session, events, options, sendkey) : []),
      ...(extra.provider ? [`- **服务商**：${redactSecrets(extra.provider, sendkey)}`] : []),
      `- **发生时间**：${formatTime(extra.time, now())}`,
      `- **触发来源**：${source}`,
      "",
      ...errorSection(classified, sendkey),
      "",
      "> DSH 可能正在自动重试；若最终仍失败，本通知在去重窗口内不会重复刷屏，请回到 DSH 查看回合结果。",
    ];
    enqueue(
      {
        title: `DSH 报错：${classified.label}`,
        short: `${title} · ${classified.label}`,
        desp: lines.join("\n"),
        tags: [...options.tags, "错误"],
      },
      stableKey(["error", session?.id ?? extra.provider, classified.category, classified.code, classified.status]),
      options.errorDedupeSeconds,
    );
  }

  async function notifyQuestions(session, questions, sourceLabel, dedupeSeed) {
    const events = session ? sessionEvents(session) : [];
    const title = session ? sessionTitle(events) : "DeepSeek Harness 任务";
    const body = questions.length
      ? renderQuestions(questions, sendkey)
      : "> 无法解析本次提问内容，请回到 DSH 查看并回答。";
    const lines = [
      ...(session ? await contextLines(session, events, options, sendkey) : []),
      `- **提问时间**：${formatTime(undefined, now())}`,
      "",
      "---",
      `## DSH 正在等待你的${sourceLabel}`,
      truncateChars(body, Math.max(options.maxResponseChars, 2_000)),
      "",
      "> 请回到 DSH 完成确认 / 选择 / 填写，agent 正在阻塞等待。",
    ];
    enqueue(
      {
        title: `DSH 待确认：${title}`,
        short: truncateChars(
          questions[0]?.question || questions[0]?.header || "agent 正在等待你的确认",
          MAX_SHORT_CHARS,
        ),
        desp: lines.join("\n"),
        tags: [...options.tags, "待确认"],
      },
      stableKey([
        "question",
        session?.id,
        questions.length
          ? questions
              .map((q) =>
                [
                  q?.header ?? "",
                  q?.question ?? "",
                  q?.detail ?? "",
                  (Array.isArray(q?.options) ? q.options : []).map((o) => o?.label ?? "").join("/"),
                ].join(":"),
              )
              .join(";")
              .slice(0, 400)
          : dedupeSeed,
      ]),
      options.questionDedupeSeconds,
    );
  }

  async function notifyApproval(session, event) {
    const events = sessionEvents(session);
    if (approvalPolicyIsNever(events)) return; // auto-rejected, no human needed
    const title = sessionTitle(events);
    const toolName = typeof event.data?.toolName === "string" ? event.data.toolName : "未知工具";
    const reason = typeof event.data?.reason === "string" ? event.data.reason : "";
    const call = findToolCall(events, event.data?.callId);
    const args = call ? parseToolArguments(call) : null;
    const lines = [
      ...(await contextLines(session, events, options, sendkey)),
      `- **提问时间**：${formatTime(event.time, now())}`,
      "",
      "---",
      "## DSH 正在等待你的批准",
      `- **工具**：\`${redactSecrets(toolName, sendkey)}\``,
    ];
    if (reason) lines.push(`- **原因**：${truncateChars(redactSecrets(reason, sendkey), 1_000)}`);
    if (args) {
      lines.push(
        "- **调用参数摘要**：",
        "",
        "```json",
        truncateChars(redactSecrets(JSON.stringify(args, null, 2), sendkey), 1_500),
        "```",
      );
    }
    lines.push("", "> 请回到 DSH 批准或拒绝，agent 正在阻塞等待。");
    enqueue(
      {
        title: `DSH 待批准：${toolName}`,
        short: truncateChars(reason || `${title} · ${toolName} 需要批准`, MAX_SHORT_CHARS),
        desp: lines.join("\n"),
        tags: [...options.tags, "待确认"],
      },
      stableKey(["approval", session?.id, event.data?.id ?? event.data?.callId ?? toolName]),
      options.questionDedupeSeconds,
    );
  }

  function handleSessionEvent(session, event) {
    try {
      if (!event || typeof event.type !== "string") return;
      if (!options.notifySubagents && isSubagentSession(session)) return;

      switch (event.type) {
        case "turn/end":
          void notifyTurnEnd(session, event).catch((error) =>
            logWarn(`serverchan-max-notify: 回合通知组装失败：${error?.message ?? error}`),
          );
          return;
        case "tool/call": {
          const toolName = event.data?.name;
          if (toolName === "ask_user_question" && options.notifyQuestions) {
            const args = parseToolArguments(event);
            const questions = Array.isArray(args?.questions) ? args.questions : [];
            void notifyQuestions(
              session,
              questions,
              "回答",
              JSON.stringify(questions).slice(0, 400) || event.data?.callId,
            ).catch((error) => logWarn(`serverchan-max-notify: 提问通知组装失败：${error?.message ?? error}`));
          } else if (toolName === "exit_plan_mode" && options.notifyPlanReview) {
            const args = parseToolArguments(event) ?? {};
            const plan =
              typeof args.plan === "string"
                ? args.plan
                : typeof args.detail === "string"
                  ? args.detail
                  : typeof args.text === "string"
                    ? args.text
                    : "";
            void notifyQuestions(
              session,
              [
                {
                  id: "plan-review",
                  header: "计划评审",
                  question: "是否批准该计划并开始执行？",
                  detail: plan,
                  options: [{ label: "批准并执行" }, { label: "继续规划 / 修改" }],
                  intent: { kind: "plan-review" },
                },
              ],
              "计划评审",
              `plan:${event.data?.callId ?? plan.slice(0, 200)}`,
            ).catch((error) => logWarn(`serverchan-max-notify: 计划通知组装失败：${error?.message ?? error}`));
          }
          return;
        }
        case "approval/asked":
          if (options.notifyApprovals) {
            void notifyApproval(session, event).catch((error) =>
              logWarn(`serverchan-max-notify: 批准通知组装失败：${error?.message ?? error}`),
            );
          }
          return;
        case "llm/retry":
          if (options.notifyRetryErrors) {
            void notifyModelError(session, extractFailure(event.data), "llm/retry（模型请求失败，DSH 已安排重试）", {
              time: event.time,
            }).catch((error) => logWarn(`serverchan-max-notify: 错误通知组装失败：${error?.message ?? error}`));
          }
          return;
        case "tool/result": {
          if (!options.notifyToolErrors) return;
          const isError = event.data?.message?.isError === true || Boolean(event.data?.error);
          if (!isError) return;
          const failure = extractFailure(event.data);
          const classified = classifyError({
            message: failure.message || event.data?.error?.reason || "工具执行失败",
            code: failure.code || event.data?.error?.code || event.data?.error?.name || "",
            status: failure.status,
          });
          const events = sessionEvents(session);
          void (async () => {
            const lines = [
              ...(await contextLines(session, events, options, sendkey)),
              `- **发生时间**：${formatTime(event.time, now())}`,
              "",
              ...errorSection(
                classified.category === "unknown"
                  ? { ...classified, label: ERROR_CATEGORIES.tool.label, advice: ERROR_CATEGORIES.tool.advice }
                  : classified,
                sendkey,
              ),
            ];
            enqueue(
              {
                title: `DSH 工具出错：${classified.label}`,
                short: classified.label,
                desp: lines.join("\n"),
                tags: [...options.tags, "错误"],
              },
              stableKey(["tool-error", session?.id, classified.code, classified.message.slice(0, 120)]),
              options.errorDedupeSeconds,
            );
          })().catch((error) => logWarn(`serverchan-max-notify: 工具错误通知组装失败：${error?.message ?? error}`));
          return;
        }
        default:
          return;
      }
    } catch (error) {
      logWarn(`serverchan-max-notify: 事件处理异常：${error?.message ?? error}`);
    }
  }

  return {
    options,
    get sendkey() {
      return sendkey;
    },
    refreshSendkey,
    handleSessionEvent,
    notifyModelError,
    notifyQuestions,
    enqueue,
  };
}

/* ------------------------------------------------------------------ */
/* Settings page routes (client.js <-> host)                           */
/* ------------------------------------------------------------------ */

function sendSettingsJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function settingsFailure(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

async function readSettingsJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > SETTINGS_BODY_LIMIT) {
      throw settingsFailure(413, "payload-too-large", "请求太大了");
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf-8").trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    throw settingsFailure(400, "bad-json", "请求体不是合法 JSON");
  }
}

/**
 * Build the settings HTTP handler. deps: { getTokenInfo, setToken,
 * getTitleAffixes, setTitleAffixes, sendTest, log? }. The token value is
 * never returned by any endpoint; only its configured state/source/mask.
 */
export function createSettingsRouteHandler(deps) {
  return async function handleSettingsRoute(req, res) {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const rest = decodeURIComponent(url.pathname.slice(SETTINGS_ROUTE_SEGMENT.length + 1));
      const method = req.method ?? "GET";

      if (rest === "config" && method === "GET") {
        const affixes = deps.getTitleAffixes();
        return sendSettingsJson(res, 200, {
          token: await deps.getTokenInfo(),
          titlePrefix: affixes.titlePrefix,
          titleSuffix: affixes.titleSuffix,
        });
      }
      if (rest === "token" && method === "POST") {
        const body = await readSettingsJsonBody(req);
        const value = typeof body.value === "string" ? body.value.trim() : "";
        if (value) {
          if (!parseMaxSendkey(value)) {
            throw settingsFailure(
              400,
              "invalid-sendkey",
              "Key 格式不对：应为 Server酱 Max 的 scx-<uid>-<24位>（旧版 Server酱3/Turbo key 需先在 Max 控制台换新）",
            );
          }
          await deps.setToken(value);
        } else {
          await deps.setToken(null);
        }
        return sendSettingsJson(res, 200, { ok: true, token: await deps.getTokenInfo() });
      }
      if (rest === "title" && method === "POST") {
        const body = await readSettingsJsonBody(req);
        const patch = {};
        if (typeof body.titlePrefix === "string") patch.titlePrefix = cleanTitleAffix(body.titlePrefix);
        if (typeof body.titleSuffix === "string") patch.titleSuffix = cleanTitleAffix(body.titleSuffix);
        if (Object.keys(patch).length === 0) {
          throw settingsFailure(400, "invalid-title-patch", "请提供 titlePrefix 或 titleSuffix");
        }
        await deps.setTitleAffixes(patch);
        const affixes = deps.getTitleAffixes();
        return sendSettingsJson(res, 200, {
          ok: true,
          titlePrefix: patch.titlePrefix ?? affixes.titlePrefix,
          titleSuffix: patch.titleSuffix ?? affixes.titleSuffix,
        });
      }
      if (rest === "test" && method === "POST") {
        const result = await deps.sendTest();
        if (!result.ok) {
          return sendSettingsJson(
            res,
            502,
            { error: { code: "send-failed", message: result.error ?? "测试通知发送失败" } },
          );
        }
        return sendSettingsJson(res, 200, { ok: true });
      }
      return sendSettingsJson(res, 404, { error: { code: "not-found", message: "没有这个接口" } });
    } catch (error) {
      const status = typeof error?.status === "number" ? error.status : 500;
      const code = typeof error?.code === "string" ? error.code : "internal-error";
      const message = error instanceof Error ? error.message : "内部错误";
      try {
        deps.log?.(`serverchan-max-notify: 设置页请求失败：${message}`);
      } catch {
        /* logging must never throw */
      }
      if (!res.destroyed && !res.writableEnded) {
        sendSettingsJson(res, status, { error: { code, message } });
      }
      return undefined;
    }
  };
}

function registerSettingsRoutes(ctx, notifier, options) {
  const safeGet = (key) => {
    try {
      return typeof ctx?.get === "function" ? ctx.get(key) : undefined;
    } catch {
      return undefined;
    }
  };
  // NOTE: never read ctx.webServer on this (uninjected) context — real
  // Cordis throws 'cannot get property "webServer" without inject'. The
  // route is registered through ctx.inject(["webServer"], ...) below, and
  // the other optional services (credentials/settings/configEditor) are
  // read per request via ctx.get(), when they are certainly settled.
  const credentialsOf = () => options.credentialsImpl ?? safeGet("credentials");

  const handler = createSettingsRouteHandler({
    log: (msg) => {
      try {
        ctx.logger?.warn?.(msg);
      } catch {
        /* ignore */
      }
    },
    getTokenInfo: async () => {
      const creds = credentialsOf();
      if (creds && typeof creds.describe === "function") {
        try {
          const info = await creds.describe(SENDKEY_CREDENTIAL_REF);
          if (info?.configured) {
            return {
              configured: true,
              source: typeof info.source === "string" ? info.source : "credential-store",
              masked: typeof info.masked === "string" ? info.masked.slice(0, 64) : undefined,
              writable: info.writable === true,
            };
          }
        } catch {
          /* fall through to legacy sources */
        }
      }
      const legacy = loadSendkey(options);
      return {
        configured: Boolean(legacy),
        source: legacy ? "环境变量/配置/密钥文件" : undefined,
        writable: Boolean(creds && typeof creds.set === "function"),
      };
    },
    setToken: async (value) => {
      const creds = credentialsOf();
      if (!creds || typeof creds.set !== "function" || typeof creds.unset !== "function") {
        throw settingsFailure(
          501,
          "credentials-unavailable",
          "当前环境没有凭据存储服务，无法在设置页保存 Key；请继续使用环境变量或密钥文件",
        );
      }
      if (value) await creds.set(SENDKEY_CREDENTIAL_REF, value);
      else await creds.unset(SENDKEY_CREDENTIAL_REF);
      await notifier.refreshSendkey();
    },
    getTitleAffixes: () => ({
      titlePrefix: options.titlePrefix,
      titleSuffix: options.titleSuffix,
    }),
    setTitleAffixes: async (patch) => {
      const settings = safeGet("settings");
      if (settings && typeof settings.update === "function") {
        await settings.update(SETTINGS_ENTRY_ID, patch);
        if ("titlePrefix" in patch) options.titlePrefix = patch.titlePrefix;
        if ("titleSuffix" in patch) options.titleSuffix = patch.titleSuffix;
        return;
      }
      const editor = safeGet("configEditor");
      const entry = ctx.fiber?.entry;
      if (entry !== undefined && editor && typeof editor.edit === "function") {
        await editor.edit(entry, (current) => ({ ...current, ...patch }));
        if ("titlePrefix" in patch) options.titlePrefix = patch.titlePrefix;
        if ("titleSuffix" in patch) options.titleSuffix = patch.titleSuffix;
        return;
      }
      throw settingsFailure(
        501,
        "config-editor-unavailable",
        "当前环境不支持在设置页保存配置，请按 README 在 profile 配置文件中修改 titlePrefix",
      );
    },
    sendTest: async () => {
      const key = await notifier.refreshSendkey();
      if (!key) return { ok: false, error: "尚未配置 Key：请先在上方填写并保存 Key" };
      const result = await sendMaxMessage(
        key,
        {
          title: "DSH 测试通知：设置页连通性测试",
          short: "Server酱通知测试",
          desp: "这是一条来自 DSH 设置页的测试通知。标题带前缀/后缀说明标题设置已生效，Token 配置正确。",
          tags: [...options.tags, "测试"],
        },
        options,
      );
      return result.ok ? { ok: true } : { ok: false, error: result.error ?? "发送失败" };
    },
  });

  const route = { kind: "prefix", path: SETTINGS_ROUTE_SEGMENT, handler };
  const registerRoute = (hostCtx) => {
    try {
      const server = hostCtx?.webServer;
      if (!server || typeof server.register !== "function") return;
      if (typeof hostCtx.effect === "function") {
        hostCtx.effect(() => server.register(route), "serverchan-max-notify: settings route");
      } else {
        server.register(route);
      }
      ctx.logger?.info?.(`serverchan-max-notify: 设置页路由已注册 ${SETTINGS_ROUTE_SEGMENT}/*`);
    } catch (error) {
      // Never silent: a swallowed registration failure is exactly how the
      // settings page ends up at "宿主未连通" with no trace in the log.
      ctx.logger?.warn?.(
        `serverchan-max-notify: 设置页路由注册失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  // Canonical registration (every shipped DSH plugin registers web routes
  // this way): defer until the webServer service is actually available to
  // this fiber via ctx.inject. A one-shot ctx.get("webServer") at apply()
  // time races host startup/recomposition — while the webServer fiber is
  // not ACTIVE yet (or its impl not committed to this fiber) it returns
  // undefined, so the route never registers and the settings page gets
  // 404 forever. ctx.inject also re-runs (disposing the old route first)
  // if the webServer impl is replaced, and never runs in headless
  // profiles, where notifications keep working without a settings page.
  if (typeof ctx?.inject === "function") {
    ctx.inject(["webServer"], registerRoute);
  } else {
    // Pre-inject Cordis hosts (and hand-made test contexts): one-shot probe.
    const webServer = safeGet("webServer");
    if (webServer && typeof webServer.register === "function") {
      registerRoute({
        webServer,
        effect: typeof ctx?.effect === "function" ? (fn, label) => ctx.effect(fn, label) : undefined,
      });
    } else {
      ctx.logger?.warn?.(
        "serverchan-max-notify: 当前宿主无 webServer，设置页不可用（环境变量/配置文件方式仍可用）",
      );
    }
  }
}

export function apply(ctx, config = {}) {
  if (normalizeConfig(config).disabled) return;

  const notifier = createNotifier(ctx, config);
  const options = notifier.options;
  // Listeners stay registered even without a usable key: the settings page can
  // supply/rotate the token later and refreshSendkey() picks it up live.
  // Until then enqueue() resolves to nothing (or an invalid key, which
  // sendMaxMessage rejects before any network call) and drops the message.
  if (!notifier.sendkey) {
    ctx.logger?.warn?.(
      "serverchan-max-notify: 未找到 Server酱 Max Key（环境变量 / config.sendkey / key 文件 / 设置页凭据存储），通知暂不发送；可在「设置 > Server酱通知」填写 Key",
    );
  } else if (!parseMaxSendkey(notifier.sendkey)) {
    ctx.logger?.warn?.(
      "serverchan-max-notify: Key 不是 Server酱 Max 格式 scx-<uid>-<24位>，通知暂不发送（旧版 Server酱3/Turbo key 请先在 Max 控制台换新，或在设置页重新填写）",
    );
  }

  // Hot-apply token changes made from the settings page (or any other surface).
  try {
    ctx.on?.("credentials/reference-updated", (ref) => {
      if (String(ref) === SENDKEY_CREDENTIAL_REF) void notifier.refreshSendkey();
    });
  } catch {
    /* older hosts without this event still resolve per send */
  }

  registerSettingsRoutes(ctx, notifier, options);

  // Durable session facts: turn ends, tool calls, approval audit, retries.
  ctx.on("session/event", (session, event) => {
    notifier.handleSessionEvent(session, event);
  });

  // Earliest model-failure hook. Observer only: always delegate via next()
  // so retry/recovery plugins keep full control of the outcome.
  if (options.notifyRequestErrors) {
    try {
      ctx.on("agent/request-error", async (payload, next) => {
        try {
          const session = payload?.agent?.session ?? null;
          if (options.notifySubagents || !isSubagentSession(session)) {
            void notifier
              .notifyModelError(session, payload?.failure ?? {}, "agent/request-error（模型请求失败）", {
                provider: typeof payload?.provider === "string" ? payload.provider : undefined,
              })
              .catch(() => {});
          }
        } catch {
          /* observer must never disturb the waterfall */
        }
        return typeof next === "function" ? next() : undefined;
      });
    } catch {
      /* older hosts without this event still get turn/end error alerts */
    }
  }

  // Direct user-question prompts from permission/other plugins that bypass
  // the ask_user_question tool. Observer only: always delegate via next();
  // content-based dedupe collapses the duplicate with the tool/call alert.
  if (options.notifyQuestions) {
    try {
      ctx.on("user-questions/request", async (request, next) => {
        try {
          const questions = Array.isArray(request?.questions) ? request.questions : [];
          const session = request?.agent?.session ?? null;
          if (options.notifySubagents || !isSubagentSession(session)) {
            void notifier
              .notifyQuestions(
                session,
                questions,
                "回答",
                JSON.stringify(questions).slice(0, 400),
              )
              .catch(() => {});
          }
        } catch {
          /* observer must never disturb the waterfall */
        }
        return typeof next === "function" ? next() : undefined;
      });
    } catch {
      /* older hosts without this seam still get tool/call question alerts */
    }
  }

  ctx.logger?.info?.(
    "serverchan-max-notify: 已启用（回合结束 / 模型报错 / 待确认将推送到 Server酱 Max）",
  );
}

export default { name, inject, Config, apply };
