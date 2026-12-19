import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { createVolatile, isVolatile, updateVolatile, volatileEntries } from "@deepseek-ai/cosmokit";

import plugin, {
  SENDKEY_CREDENTIAL_REF,
  SETTINGS_ROUTE_SEGMENT,
  apply,
  applyTitleAffixes,
  classifyError,
  loadSendkey,
  maxSendUrl,
  parseMaxSendkey,
  redactSecrets,
  sendMaxMessage,
} from "../lib/index.js";

// Obviously fake test key: scx-<uid>-<24 base62 chars>. Never a real secret.
const FAKE_KEY = "scx-12345-ABCDEFGHIJKLMNOPQRSTUVWX";

function jsonResponse(status, body, headers = {}) {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    json: async () => body,
  };
}

function recordingFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return queue.length > 1 ? queue.shift() : queue[0];
  };
  return { calls, fetchImpl };
}

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function fakeCtx() {
  const listeners = new Map();
  const logs = [];
  return {
    listeners,
    logs,
    logger: {
      info: (msg) => logs.push(["info", msg]),
      warn: (msg) => logs.push(["warn", msg]),
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    emit(event, ...args) {
      return Promise.all((listeners.get(event) ?? []).map((fn) => fn(...args)));
    },
  };
}

function fakeSession(events = [], header = {}) {
  return {
    id: "session-test-1",
    header: { cwd: "/tmp", delegationDepth: 0, ...header },
    snapshotEvents: () => events,
    requestHeader: () => ({ config: { provider: "openrouter", model: "free-model" } }),
  };
}

const baseEvents = [
  { type: "session/title", data: { title: "测试任务" } },
  {
    type: "assistant/message",
    data: { message: { content: [{ type: "text", text: "已经完成，结果如下。" }] } },
  },
];

function mount(config = {}) {
  const ctx = fakeCtx();
  const { calls, fetchImpl } = recordingFetch([
    jsonResponse(200, { pushid: "401", message_id: "401" }, { "x-request-id": "req-1" }),
  ]);
  apply(ctx, { sendkey: FAKE_KEY, fetchImpl, sleepImpl: async () => {}, ...config });
  return { ctx, calls };
}

test("parseMaxSendkey accepts Max keys and rejects legacy keys", () => {
  assert.deepEqual(parseMaxSendkey(FAKE_KEY), { uid: "12345" });
  assert.equal(maxSendUrl(FAKE_KEY), "https://12345.max.ft07.com/v1/send");
  assert.equal(parseMaxSendkey("sctp123tABCDEFGHIJKLMNOP"), null);
  assert.equal(parseMaxSendkey("SCTABCDEFGHIJKLMNOP"), null);
  assert.equal(parseMaxSendkey("scx-12345-tooshort"), null);
  assert.equal(maxSendUrl("not-a-key"), null);
});

test("loadSendkey prefers the environment variable", () => {
  const saved = process.env.SERVERCHAN_SENDKEY;
  try {
    process.env.SERVERCHAN_SENDKEY = FAKE_KEY;
    assert.equal(loadSendkey({ sendkey: "scx-99999-ABCDEFGHIJKLMNOPQRSTUVWX" }), FAKE_KEY);
    delete process.env.SERVERCHAN_SENDKEY;
    assert.equal(loadSendkey({ sendkey: FAKE_KEY }), FAKE_KEY);
  } finally {
    if (saved === undefined) delete process.env.SERVERCHAN_SENDKEY;
    else process.env.SERVERCHAN_SENDKEY = saved;
  }
});

test("classifyError covers rate limit, auth, quota, timeout, network, provider", () => {
  assert.equal(classifyError({ status: 429, message: "Too Many Requests" }).category, "rate-limit");
  assert.equal(classifyError({ code: "RATE_LIMITED", message: "slow down" }).category, "rate-limit");
  assert.equal(classifyError({ status: 401, message: "Invalid API key" }).category, "auth");
  assert.equal(classifyError({ status: 403, message: "Forbidden" }).category, "auth");
  assert.equal(classifyError({ status: 402, message: "insufficient balance" }).category, "quota");
  assert.equal(classifyError({ code: "TIMEOUT", message: "request timed out" }).category, "timeout");
  assert.equal(classifyError({ message: "fetch failed: ECONNRESET" }).category, "network");
  assert.equal(classifyError({ status: 503, message: "upstream unavailable" }).category, "provider");
  assert.equal(
    classifyError({ code: "CONTEXT_WINDOW_EXCEEDED", message: "too long" }).category,
    "context-window",
  );
  const classified = classifyError({ status: 429, code: "rate_limited", providerRetryAfterMs: 30000 });
  assert.match(classified.advice, /重试|切换模型/);
  assert.equal(classified.providerRetryAfterMs, 30000);
});

test("redactSecrets strips keys and credential assignments", () => {
  const text = `key=${FAKE_KEY} api_key: sk-1234567890abcdef Authorization: Bearer abcdefghijklmnop`;
  const out = redactSecrets(text, FAKE_KEY);
  assert.ok(!out.includes(FAKE_KEY));
  assert.ok(!out.includes("sk-1234567890abcdef"));
  assert.ok(!out.includes("abcdefghijklmnop"));
  assert.match(out, /<redacted>/);
});

test("sendMaxMessage posts JSON with Bearer auth to the uid domain", async () => {
  const { calls, fetchImpl } = recordingFetch([
    jsonResponse(200, { pushid: "401", message_id: "401" }, { "x-request-id": "req-9" }),
  ]);
  const result = await sendMaxMessage(
    FAKE_KEY,
    { title: "标".repeat(150), desp: "正文 **Markdown**", short: "摘".repeat(300), tags: ["DSH", "DSH", "错误"] },
    { fetchImpl, sleepImpl: async () => {} },
  );
  assert.equal(result.ok, true);
  assert.equal(result.messageId, "401");
  assert.equal(result.requestId, "req-9");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://12345.max.ft07.com/v1/send");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${FAKE_KEY}`);
  assert.ok(!calls[0].init.body.includes(FAKE_KEY));
  assert.ok(calls[0].body.title.length <= 100);
  assert.ok(calls[0].body.short.length <= 200);
  assert.deepEqual(calls[0].body.tags, ["DSH", "错误"]);
});

test("sendMaxMessage truncates desp below the 32KB SCMax limit", async () => {
  const { calls, fetchImpl } = recordingFetch([jsonResponse(200, { message_id: "1" })]);
  await sendMaxMessage(FAKE_KEY, { title: "t", desp: "汉".repeat(30000) }, { fetchImpl });
  assert.ok(Buffer.byteLength(calls[0].body.desp, "utf-8") <= 30000);
});

test("sendMaxMessage retries 5xx but never 401 or (by default) 429", async () => {
  const flaky = recordingFetch([
    jsonResponse(503, { code: "unavailable" }),
    jsonResponse(200, { message_id: "2" }),
  ]);
  const retried = await sendMaxMessage(FAKE_KEY, { title: "t" }, { fetchImpl: flaky.fetchImpl, sleepImpl: async () => {} });
  assert.equal(retried.ok, true);
  assert.equal(flaky.calls.length, 2);

  const auth = recordingFetch([jsonResponse(401, { code: "invalid_key" })]);
  const authResult = await sendMaxMessage(FAKE_KEY, { title: "t" }, { fetchImpl: auth.fetchImpl, sleepImpl: async () => {} });
  assert.equal(authResult.ok, false);
  assert.equal(authResult.code, "invalid_key");
  assert.equal(auth.calls.length, 1);

  const limited = recordingFetch([
    jsonResponse(429, { code: "rate_limited" }, { "retry-after": "5" }),
  ]);
  const limitedResult = await sendMaxMessage(FAKE_KEY, { title: "t" }, { fetchImpl: limited.fetchImpl, sleepImpl: async () => {} });
  assert.equal(limitedResult.ok, false);
  assert.equal(limited.calls.length, 1);
});

test("turn/end completed sends a completion notification", async () => {
  const { ctx, calls } = mount();
  const session = fakeSession(baseEvents);
  await ctx.emit("session/event", session, {
    type: "turn/end",
    time: Date.now(),
    data: { turn: 1, reason: { kind: "completed" } },
  });
  await waitFor(() => calls.length === 1);
  assert.match(calls[0].body.title, /DSH 完成/);
  assert.match(calls[0].body.desp, /测试任务/);
  assert.match(calls[0].body.desp, /openrouter \/ free-model/);
  assert.match(calls[0].body.desp, /已经完成/);
  assert.ok(!calls[0].init.body.includes(FAKE_KEY));
});

test("turn/end error sends classified detail and dedupes repeats", async () => {
  const { ctx, calls } = mount();
  const session = fakeSession(baseEvents);
  const event = {
    type: "turn/end",
    time: Date.now(),
    data: {
      turn: 2,
      reason: {
        kind: "error",
        error: {
          message: `OpenRouter rate limit exceeded for key ${FAKE_KEY}`,
          code: "rate_limited",
          status: 429,
          providerRetryAfterMs: 60000,
        },
      },
    },
  };
  await ctx.emit("session/event", session, event);
  await waitFor(() => calls.length === 1);
  assert.match(calls[0].body.title, /速率超限/);
  assert.match(calls[0].body.desp, /HTTP 状态.*429/);
  assert.match(calls[0].body.desp, /建议处理/);
  assert.ok(!calls[0].body.desp.includes(FAKE_KEY));

  await ctx.emit("session/event", session, event);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(calls.length, 1, "duplicate error inside the window must be suppressed");
});

test("agent/request-error observer notifies auth failures and delegates", async () => {
  const { ctx, calls } = mount();
  const session = fakeSession(baseEvents);
  let delegated = false;
  const result = await ctx.listeners.get("agent/request-error")[0](
    {
      agent: { session },
      provider: "openrouter",
      failure: { message: "Invalid API key provided", code: "invalid_api_key", status: 401 },
    },
    async () => {
      delegated = true;
      return undefined;
    },
  );
  assert.equal(delegated, true);
  assert.equal(result, undefined);
  await waitFor(() => calls.length === 1);
  assert.match(calls[0].body.title, /API 密钥/);
  assert.match(calls[0].body.desp, /agent\/request-error/);
});

test("ask_user_question notifies once across tool/call and user-questions/request", async () => {
  const { ctx, calls } = mount();
  const session = fakeSession(baseEvents);
  const questions = [
    {
      id: "mode",
      header: "确认",
      question: "要继续发布吗？",
      options: [
        { label: "继续", description: "立即发布" },
        { label: "暂停" },
      ],
    },
    { id: "note", question: "请填写发布说明" },
  ];
  await ctx.emit("session/event", session, {
    type: "tool/call",
    data: { turn: 1, step: 1, callId: "call-1", name: "ask_user_question", arguments: JSON.stringify({ questions }) },
  });
  await waitFor(() => calls.length === 1);
  assert.match(calls[0].body.title, /待确认/);
  assert.match(calls[0].body.desp, /要继续发布吗/);
  assert.match(calls[0].body.desp, /继续 — 立即发布/);
  assert.match(calls[0].body.desp, /需要你填写文字回答/);

  let delegated = false;
  await ctx.listeners.get("user-questions/request")[0](
    { questions, agent: { session } },
    async () => {
      delegated = true;
      return { answers: [] };
    },
  );
  assert.equal(delegated, true);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(calls.length, 1, "the same question via the second seam must dedupe");
});

test("approval/asked notifies with tool context; policy never stays silent", async () => {
  const { ctx, calls } = mount();
  const events = [
    ...baseEvents,
    {
      type: "tool/call",
      data: {
        turn: 1,
        step: 1,
        callId: "call-9",
        name: "bash",
        arguments: JSON.stringify({ command: "rm -rf build", api_key: "sk-1234567890abcdef" }),
      },
    },
  ];
  const session = fakeSession(events);
  await ctx.emit("session/event", session, {
    type: "approval/asked",
    time: Date.now(),
    data: { id: "appr-1", toolName: "bash", callId: "call-9", reason: "删除构建目录需要批准" },
  });
  await waitFor(() => calls.length === 1);
  assert.match(calls[0].body.title, /待批准：bash/);
  assert.match(calls[0].body.desp, /删除构建目录需要批准/);
  assert.match(calls[0].body.desp, /rm -rf build/);
  assert.ok(!calls[0].body.desp.includes("sk-1234567890abcdef"));

  const neverSession = fakeSession([...events, { type: "approval/policy", data: { policy: "never" } }]);
  await ctx.emit("session/event", neverSession, {
    type: "approval/asked",
    time: Date.now(),
    data: { id: "appr-2", toolName: "bash", callId: "call-9", reason: "x" },
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(calls.length, 1);
});

test("exit_plan_mode notifies as a plan review", async () => {
  const { ctx, calls } = mount();
  const session = fakeSession(baseEvents);
  await ctx.emit("session/event", session, {
    type: "tool/call",
    data: {
      turn: 1,
      step: 1,
      callId: "call-plan",
      name: "exit_plan_mode",
      arguments: JSON.stringify({ plan: "1. 写代码\n2. 跑测试\n3. 发布" }),
    },
  });
  await waitFor(() => calls.length === 1);
  assert.match(calls[0].body.desp, /计划评审/);
  assert.match(calls[0].body.desp, /跑测试/);
});

test("subagent sessions are skipped by default", async () => {
  const { ctx, calls } = mount();
  const session = fakeSession(baseEvents, { delegationDepth: 1 });
  await ctx.emit("session/event", session, {
    type: "turn/end",
    time: Date.now(),
    data: { turn: 1, reason: { kind: "completed" } },
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(calls.length, 0);
});

test("legacy SendKey warns, keeps listeners, and never sends", async () => {
  const ctx = fakeCtx();
  const { calls, fetchImpl } = recordingFetch([jsonResponse(200, { message_id: "1" })]);
  const saved = process.env.SERVERCHAN_SENDKEY;
  try {
    delete process.env.SERVERCHAN_SENDKEY;
    apply(ctx, { sendkey: "sctp123tABCDEFGHIJKLMNOP", fetchImpl, sleepImpl: async () => {} });
  } finally {
    if (saved !== undefined) process.env.SERVERCHAN_SENDKEY = saved;
  }
  assert.ok(ctx.listeners.has("session/event"), "listeners stay registered so a fixed key can take effect live");
  assert.ok(ctx.logs.some(([level, msg]) => level === "warn" && /Max 格式/.test(msg)));
  assert.ok(!JSON.stringify(ctx.logs).includes("sctp123t"));
  await ctx.emit("session/event", fakeSession(baseEvents), {
    type: "turn/end",
    time: Date.now(),
    data: { turn: 1, reason: { kind: "completed" } },
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(calls.length, 0, "invalid-format key must never reach the network");
});

test("credential-store SendKey outranks config and works with no config key", async () => {
  const creds = { resolve: async () => ({ value: FAKE_KEY, source: "stored" }) };
  const other = "scx-99999-ABCDEFGHIJKLMNOPQRSTUVWX";

  const a = mount({ sendkey: other, credentialsImpl: creds });
  await a.ctx.emit("session/event", fakeSession(baseEvents), {
    type: "turn/end",
    time: Date.now(),
    data: { turn: 1, reason: { kind: "completed" } },
  });
  await waitFor(() => a.calls.length === 1);
  assert.equal(a.calls[0].init.headers.Authorization, `Bearer ${FAKE_KEY}`, "stored credential outranks inline config");

  const b = mount({ sendkey: undefined, credentialsImpl: creds });
  await b.ctx.emit("session/event", fakeSession(baseEvents), {
    type: "turn/end",
    time: Date.now(),
    data: { turn: 1, reason: { kind: "completed" } },
  });
  await waitFor(() => b.calls.length === 1);
  assert.equal(b.calls[0].init.headers.Authorization, `Bearer ${FAKE_KEY}`);
});

function mockReq(method, path, body) {
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  req.method = method;
  req.url = path;
  return req;
}

function mockRes() {
  return {
    status: null,
    body: null,
    destroyed: false,
    writableEnded: false,
    writeHead(status) {
      this.status = status;
    },
    end(body) {
      this.body = body;
      this.writableEnded = true;
    },
  };
}

test("settings routes: token save/clear, title save, test send, never leak token value", async (t) => {
  // Isolate from the developer machine's real env/key file: legacy-source
  // detection in GET /config must deterministically start unconfigured.
  const savedEnv = process.env.SERVERCHAN_SENDKEY;
  const savedHome = process.env.DSH_HOME;
  delete process.env.SERVERCHAN_SENDKEY;
  process.env.DSH_HOME = "Z:\\__dsh_serverchan_test_no_home__";
  t.after(() => {
    if (savedEnv !== undefined) process.env.SERVERCHAN_SENDKEY = savedEnv;
    if (savedHome !== undefined) process.env.DSH_HOME = savedHome;
    else delete process.env.DSH_HOME;
  });
  const ctx = fakeCtx();
  let stored = null;
  const creds = {
    resolve: async () => (stored ? { value: stored, source: "stored" } : undefined),
    describe: async () => ({ configured: Boolean(stored), source: stored ? "stored" : undefined, writable: true }),
    set: async (ref, value) => {
      assert.equal(ref, SENDKEY_CREDENTIAL_REF);
      stored = value;
    },
    unset: async () => {
      stored = null;
    },
  };
  const settingsUpdates = [];
  let route = null;
  const { calls, fetchImpl } = recordingFetch([jsonResponse(200, { message_id: "9" })]);
  const fakeWebServer = {
    register: (r) => {
      route = r;
    },
  };
  // Regression trap: direct ctx.webServer access without inject throws in
  // real Cordis. This legacy-shaped context has no ctx.inject, so the
  // plugin falls back to a one-shot ctx.get("webServer") probe.
  Object.defineProperty(ctx, "webServer", {
    get() {
      throw new Error('cannot get property "webServer" without inject');
    },
  });
  ctx.get = (key) =>
    key === "credentials"
      ? creds
      : key === "settings"
        ? { update: async (ns, patch) => settingsUpdates.push([ns, patch]) }
        : key === "webServer"
          ? fakeWebServer
          : undefined;
  ctx.effect = (fn) => fn();

  apply(ctx, { fetchImpl, sleepImpl: async () => {} });
  assert.ok(route, "settings route must be registered");
  assert.equal(route.kind, "prefix");
  assert.equal(route.path, SETTINGS_ROUTE_SEGMENT);
  const call = async (method, path, body) => {
    const res = mockRes();
    await route.handler(mockReq(method, path, body), res);
    return { status: res.status, json: res.body ? JSON.parse(res.body) : null, raw: res.body ?? "" };
  };

  const before = await call("GET", `${SETTINGS_ROUTE_SEGMENT}/config`);
  assert.equal(before.status, 200);
  assert.equal(before.json.token.configured, false);

  const bad = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/token`, { value: "not-a-max-key" });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, "invalid-sendkey");
  assert.equal(stored, null);

  const savedToken = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/token`, { value: FAKE_KEY });
  assert.equal(savedToken.status, 200);
  assert.equal(savedToken.json.token.configured, true);
  assert.equal(stored, FAKE_KEY);
  assert.ok(!savedToken.raw.includes(FAKE_KEY), "token value must never be returned");

  const title = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/title`, { titlePrefix: " [家用机] " });
  assert.equal(title.status, 200);
  assert.deepEqual(settingsUpdates, [["serverchan-max-notify", { titlePrefix: "[家用机]" }]]);
  assert.equal(title.json.titlePrefix, "[家用机]");
  assert.equal(title.json.titleSuffix, "");

  const suffix = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/title`, { titleSuffix: " @办公室 " });
  assert.equal(suffix.status, 200);
  assert.deepEqual(settingsUpdates, [
    ["serverchan-max-notify", { titlePrefix: "[家用机]" }],
    ["serverchan-max-notify", { titleSuffix: "@办公室" }],
  ]);
  assert.equal(suffix.json.titlePrefix, "[家用机]");
  assert.equal(suffix.json.titleSuffix, "@办公室");

  const emptyTitle = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/title`, {});
  assert.equal(emptyTitle.status, 400);
  assert.equal(emptyTitle.json.error.code, "invalid-title-patch");

  const testRes = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/test`);
  assert.equal(testRes.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${FAKE_KEY}`);
  assert.equal(calls[0].body.title, "[家用机] DSH 测试通知：设置页连通性测试 @办公室");

  const cleared = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/token`, { value: "" });
  assert.equal(cleared.status, 200);
  assert.equal(stored, null);
  assert.equal(cleared.json.token.configured, false);
});

test("settings routes: registration defers via ctx.inject until webServer arrives", () => {
  // The DSH 0.3 failure mode: at apply() time the webServer fiber is not
  // ACTIVE yet, so a one-shot ctx.get("webServer") returns undefined and
  // the route never registers (settings page: 404 -> "宿主未连通").
  // Registration must wait for ctx.inject(["webServer"], ...) instead.
  const ctx = fakeCtx();
  let injectedDeps = null;
  let injectCallback = null;
  ctx.inject = (deps, callback) => {
    injectedDeps = deps;
    injectCallback = callback;
  };
  Object.defineProperty(ctx, "webServer", {
    get() {
      throw new Error('cannot get property "webServer" without inject');
    },
  });
  ctx.get = () => undefined; // webServer not available at apply time
  apply(ctx, { sendkey: FAKE_KEY, fetchImpl: async () => { throw new Error("unused"); }, sleepImpl: async () => {} });
  assert.deepEqual(injectedDeps, ["webServer"]);
  assert.equal(typeof injectCallback, "function");

  let route = null;
  const webCtx = {
    webServer: {
      register: (r) => {
        route = r;
        return () => { route = null; };
      },
    },
    effect: (fn) => fn(),
  };
  injectCallback(webCtx);
  assert.ok(route, "route must register once webServer becomes available");
  assert.equal(route.kind, "prefix");
  assert.equal(route.path, SETTINGS_ROUTE_SEGMENT);
  assert.ok(ctx.logs.some(([level, msg]) => level === "info" && /路由已注册/.test(msg)));
});

test("applyTitleAffixes: empty affixes are a no-op (fresh install unchanged)", () => {
  assert.equal(applyTitleAffixes("DSH 完成：测试任务"), "DSH 完成：测试任务");
  assert.equal(applyTitleAffixes("DSH 完成：测试任务", {}), "DSH 完成：测试任务");
  assert.equal(applyTitleAffixes("DSH 完成：测试任务", { titlePrefix: "   ", titleSuffix: "\n\t" }), "DSH 完成：测试任务");
  assert.equal(applyTitleAffixes("标".repeat(150), {}).length, 100);
});

test("applyTitleAffixes: prefix, suffix, both, whitespace collapsing", () => {
  assert.equal(applyTitleAffixes("DSH 完成：测试任务", { titlePrefix: "[工作站]" }), "[工作站] DSH 完成：测试任务");
  assert.equal(applyTitleAffixes("DSH 完成：测试任务", { titleSuffix: "@工作站" }), "DSH 完成：测试任务 @工作站");
  assert.equal(
    applyTitleAffixes("DSH 完成：测试任务", { titlePrefix: "[家用机]", titleSuffix: "@Win" }),
    "[家用机] DSH 完成：测试任务 @Win",
  );
  assert.equal(applyTitleAffixes("DSH 完成：x", { titlePrefix: "  我的\n电脑  " }), "我的 电脑 DSH 完成：x");
});

test("applyTitleAffixes: long titles truncate the core, never the affixes", () => {
  const out = applyTitleAffixes("标".repeat(150), { titlePrefix: "[A]", titleSuffix: "[Z]" });
  assert.ok(out.length <= 100);
  assert.ok(out.startsWith("[A] "));
  assert.ok(out.endsWith(" [Z]"));
  const capped = applyTitleAffixes("DSH 完成：x", { titlePrefix: "字".repeat(50) });
  assert.ok(capped.startsWith(`${"字".repeat(32)} `));
});

test("titlePrefix/titleSuffix decorate sent titles; secrets in affixes are redacted", async () => {
  const { ctx, calls } = mount({ titlePrefix: "[办公室]", titleSuffix: "@Win" });
  const session = fakeSession(baseEvents);
  await ctx.emit("session/event", session, {
    type: "turn/end",
    time: Date.now(),
    data: { turn: 1, reason: { kind: "completed" } },
  });
  await waitFor(() => calls.length === 1);
  assert.equal(calls[0].body.title, "[办公室] DSH 完成：测试任务 @Win");

  const secret = recordingFetch([jsonResponse(200, { message_id: "7" })]);
  await sendMaxMessage(
    FAKE_KEY,
    { title: "DSH 完成：x" },
    { fetchImpl: secret.fetchImpl, titlePrefix: FAKE_KEY },
  );
  assert.ok(!secret.calls[0].body.title.includes(FAKE_KEY), "affix must be redacted");
  assert.match(secret.calls[0].body.title, /<redacted>/);
});

test("volatile titlePrefix/titleSuffix update live via settings.update without restart", async () => {
  const resolved = plugin.Config({});
  const ctx = fakeCtx();
  let route = null;
  const { calls, fetchImpl } = recordingFetch([
    jsonResponse(200, { message_id: "1" }),
    jsonResponse(200, { message_id: "2" }),
  ]);
  const fakeWebServer = { register: (r) => { route = r; } };
  ctx.get = (key) =>
    key === "webServer"
      ? fakeWebServer
      : key === "settings"
        ? {
            update: async (entryId, patch) => {
              assert.equal(entryId, "serverchan-max-notify");
              if ("titlePrefix" in patch) updateVolatile(resolved.titlePrefix, createVolatile(patch.titlePrefix));
              if ("titleSuffix" in patch) updateVolatile(resolved.titleSuffix, createVolatile(patch.titleSuffix));
            },
          }
        : undefined;
  ctx.effect = (fn) => fn();

  apply(ctx, { ...resolved, sendkey: FAKE_KEY, fetchImpl, sleepImpl: async () => {} });
  const call = async (method, path, body) => {
    const res = mockRes();
    await route.handler(mockReq(method, path, body), res);
    return { status: res.status, json: res.body ? JSON.parse(res.body) : null };
  };

  // Save prefix only: suffix remains empty and live notifications pick it up immediately.
  const p = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/title`, { titlePrefix: "[家用机]" });
  assert.equal(p.status, 200);
  assert.equal(p.json.titlePrefix, "[家用机]");
  assert.equal(p.json.titleSuffix, "");

  const afterPrefix = await call("GET", `${SETTINGS_ROUTE_SEGMENT}/config`);
  assert.equal(afterPrefix.json.titlePrefix, "[家用机]");
  assert.equal(afterPrefix.json.titleSuffix, "");

  // Save suffix only: prefix is preserved and notifications reflect both.
  const s = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/title`, { titleSuffix: "@书房" });
  assert.equal(s.status, 200);
  assert.equal(s.json.titlePrefix, "[家用机]");
  assert.equal(s.json.titleSuffix, "@书房");

  await ctx.emit("session/event", fakeSession(baseEvents), {
    type: "turn/end",
    time: Date.now(),
    data: { turn: 1, reason: { kind: "completed" } },
  });
  await waitFor(() => calls.length === 1);
  assert.equal(calls[0].body.title, "[家用机] DSH 完成：测试任务 @书房");

  const testRes = await call("POST", `${SETTINGS_ROUTE_SEGMENT}/test`);
  assert.equal(testRes.status, 200);
  assert.equal(calls[1].body.title, "[家用机] DSH 测试通知：设置页连通性测试 @书房");
});

test("plugin exports the official name/Config/apply shape", () => {
  assert.equal(plugin.name, "serverchan-max-notify");
  assert.equal(typeof plugin.apply, "function");
  assert.equal(typeof plugin.Config, "function");
  const resolved = plugin.Config({});
  assert.equal(resolved.notifyQuestions, true);
  assert.equal(resolved.notifyApprovals, true);
  assert.deepEqual(resolved.reasons, ["completed", "blocked", "error", "max-tokens", "aborted"]);
  assert.ok(isVolatile(resolved.titlePrefix), "titlePrefix must be a volatile schema field for settings.update");
  assert.ok(isVolatile(resolved.titleSuffix), "titleSuffix must be a volatile schema field for settings.update");
  assert.equal(resolved.titlePrefix.get(), "");
  assert.equal(resolved.titleSuffix.get(), "");
  assert.deepEqual(
    volatileEntries(resolved).map((entry) => entry.path.join(".")),
    ["titlePrefix", "titleSuffix"],
  );
  assert.equal(SENDKEY_CREDENTIAL_REF, "SERVERCHAN_SENDKEY");
  assert.equal(SETTINGS_ROUTE_SEGMENT, "/serverchan-notify");
});
