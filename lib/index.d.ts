import type { Context } from "@deepseek-ai/cordis";
import type Schema from "@deepseek-ai/schemastery";

/** Configuration accepted by the dsh-serverchan-max-notify plugin. */
export interface Config {
  /** Inline ServerChan Max SendKey (`scx-<uid>-<24 chars>`). The SERVERCHAN_SENDKEY env var outranks it. */
  sendkey?: string;
  /** Path to a file containing the SendKey; `~` is expanded. */
  sendkeyFile?: string;
  /** Disable without removing the loader row (default false). */
  disabled?: boolean;
  /** Which turn/end reason kinds trigger a push (default completed/blocked/error/max-tokens/aborted). */
  reasons?: string[];
  /** Push when the agent asks a question and waits (default true). */
  notifyQuestions?: boolean;
  /** Push on approval/asked permission prompts (default true). */
  notifyApprovals?: boolean;
  /** Push on exit_plan_mode plan reviews (default true). */
  notifyPlanReview?: boolean;
  /** Push on agent/request-error model failures (default true). */
  notifyRequestErrors?: boolean;
  /** Push on llm/retry scheduled retries (default true). */
  notifyRetryErrors?: boolean;
  /** Push on tool/result errors (default false; can be noisy). */
  notifyToolErrors?: boolean;
  /** Also push subagent sessions (default false). */
  notifySubagents?: boolean;
  /** Include title/model/cwd/branch/session context (default true). */
  includeContext?: boolean;
  /** Include the latest reply excerpt on turn end (default true). */
  includeReplyExcerpt?: boolean;
  /** HTTP timeout in milliseconds (default 10000). */
  timeoutMs?: number;
  /** Retries for transient send failures (default 2). */
  maxRetries?: number;
  /** Retry SCMax 429s honoring Retry-After (default false). */
  retryOn429?: boolean;
  /** Reply/question excerpt truncation length (default 8000). */
  maxResponseChars?: number;
  /** Error-alert dedupe window in seconds (default 600). */
  errorDedupeSeconds?: number;
  /** Question/approval dedupe window in seconds (default 120). */
  questionDedupeSeconds?: number;
  /** SCMax tags attached to every notification (default ["DSH"]). */
  tags?: string[];
}

export declare const name: string;
export declare const inject: string[];
export declare const Config: Schema<Config>;
export declare function apply(ctx: Context, config?: Config): void;

export declare function loadSendkey(config?: Config): string;
export declare function parseMaxSendkey(sendkey: string): { uid: string } | null;
export declare function maxSendUrl(sendkey: string): string | null;
export declare function redactSecrets(text: string, knownSecret?: string): string;

export interface ClassifiedError {
  category: string;
  label: string;
  advice: string;
  code?: string;
  status?: number;
  message: string;
  providerRetryAfterMs?: number;
  requestId?: string;
}
export declare function classifyError(failure: {
  message?: string;
  code?: string;
  status?: number;
  providerRetryAfterMs?: number;
  requestId?: string;
}): ClassifiedError;

export interface SendResult {
  ok: boolean;
  status?: number;
  code?: string;
  requestId?: string;
  messageId?: string;
  error?: string;
}
export declare function sendMaxMessage(
  sendkey: string,
  message: { title: string; desp?: string; short?: string; tags?: string[] },
  options?: {
    timeoutMs?: number;
    maxRetries?: number;
    retryOn429?: boolean;
    fetchImpl?: typeof fetch;
    sleepImpl?: (ms: number) => Promise<void>;
    nowImpl?: () => number;
  },
): Promise<SendResult>;

declare const plugin: {
  name: string;
  inject: string[];
  Config: Schema<Config>;
  apply: typeof apply;
};
export default plugin;
