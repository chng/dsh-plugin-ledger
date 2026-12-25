// dsh-plugin-ledger — DSH host plugin: tools + system prompt + web API.
import path from "node:path";
import os from "node:os";
import * as core from "./core.mjs";
import * as email from "./email.mjs";

let defineTool;
try {
  ({ defineTool } = await import("@deepseek-ai/dsh-tools"));
} catch (e1) {
  ({ defineTool } = await import("file://" + path.join(os.homedir(), ".dsh/runtime/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js")));
}

export const name = "ledger";
export const inject = ["tools", "systemPrompt"];

const OUTPUT = {
  schema: { type: "object", additionalProperties: true },
  render: (_args, value) => [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 1) }],
};
const READ = (title, rawInput) => ({ card: "generic", title, kind: "read", rawInput });
const WRITE = (title, rawInput) => ({ card: "generic", title, kind: "write", rawInput });

function json(res, code, value) {
  const body = JSON.stringify(value);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}

/** Build the HTTP handler, exported for tests (no DSH needed). */
export function createLedgerApi(dir) {
  const monthNow = () => core.shanghaiToday().slice(0, 7);
  return async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;
    try {
      if (req.method === "GET" && p === "/api/ledger/summary") {
        const month = url.searchParams.get("month") || monthNow();
        const s = core.monthSummary(dir, month);
        const q = core.queryTransactions(dir, { month, limit: 100 });
        const rules = core.loadRules(dir);
        return json(res, 200, { ok: true, month, summary: s, recent: q.items, categories: rules.categories || core.CATEGORIES, dir });
      }
      if (req.method === "GET" && p === "/api/ledger/list") {
        const opts = {};
        for (const k of ["month", "from", "to", "category", "subcategory", "txn_type", "merchant", "q"]) {
          const v = url.searchParams.get(k); if (v) opts[k] = v;
        }
        const lim = url.searchParams.get("limit"); if (lim) opts.limit = Number(lim);
        return json(res, 200, core.queryTransactions(dir, opts));
      }
      if (req.method === "GET" && p === "/api/ledger/rules") {
        return json(res, 200, { ok: true, ...core.loadRules(dir) });
      }
      if (req.method === "GET" && p === "/api/ledger/stats") {
        return json(res, 200, { ok: true, ...core.ledgerStats(dir) });
      }
      if (req.method === "POST" && p === "/api/ledger/add") {
        const body = await readBody(req);
        body.source = body.source || "manual";
        const r = core.addTransaction(dir, body);
        return json(res, 200, r);
      }
      if (req.method === "POST" && p === "/api/ledger/void") {
        const body = await readBody(req);
        return json(res, 200, core.voidTransaction(dir, String(body.id || ""), String(body.reason || "")));
      }
      if (req.method === "POST" && p === "/api/ledger/revise") {
        const body = await readBody(req);
        const id = String(body.id || "");
        const changes = body.changes || body;
        return json(res, 200, core.reviseTransaction(dir, id, changes));
      }
      if (req.method === "POST" && p === "/api/ledger/report") {
        const body = await readBody(req);
        return json(res, 200, { ok: true, ...core.monthReport(dir, body.month || monthNow()) });
      }
      if (p.startsWith("/api/ledger/email/")) {
        if (req.method === "GET" && p === "/api/ledger/email/settings") {
          return json(res, 200, { ok: true, status: email.emailStatus(dir), defaultDomains: email.DEFAULT_BANK_DOMAINS,
            providers: Object.fromEntries(Object.entries(email.EMAIL_PROVIDERS).map(([k, v]) => [k, { label: v.label, host: v.host, port: v.port }])) });
        }
        if (req.method === "POST" && p === "/api/ledger/email/test") { const body = await readBody(req); return json(res, 200, await email.testEmailConnection(dir, body)); }
        if (req.method === "POST" && p === "/api/ledger/email/enable") { const body = await readBody(req); return json(res, 200, await email.enableEmail(dir, body)); }
        if (req.method === "POST" && p === "/api/ledger/email/disable") { const body = await readBody(req); return json(res, 200, email.disableEmail(dir, body.id)); }
        if (req.method === "POST" && p === "/api/ledger/email/disconnect") { const body = await readBody(req); return json(res, 200, email.disconnectEmail(dir, body.id)); }
        if (req.method === "POST" && p === "/api/ledger/email/options") { const body = await readBody(req); return json(res, 200, email.saveEmailOptions(dir, body)); }
        if (req.method === "POST" && p === "/api/ledger/email/scan") { const body = await readBody(req); return json(res, 200, await email.scanEmail(dir, body || {})); }
        if (req.method === "POST" && p === "/api/ledger/email/preview") {
          const body = await readBody(req);
          const items = Array.isArray(body.items) ? body.items : [body];
          const out = [];
          for (const it of items) out.push(await email.previewEmail(dir, it));
          return json(res, 200, { ok: true, items: out });
        }
        if (req.method === "POST" && p === "/api/ledger/email/import") { const body = await readBody(req); return json(res, 200, await email.importEmailRows(dir, body)); }
      }
      return json(res, 404, { ok: false, error: "not found" });
    } catch (error) {
      return json(res, 400, { ok: false, error: String(error && error.message ? error.message : error) });
    }
  };
}

export function apply(ctx, config = {}) {
  const dir = config.ledgerDir || core.DEFAULT_LEDGER_DIR;
  core.initLedger(dir);

  ctx.systemPrompt.section({
    name: "tool:ledger",
    order: 2460,
    text: [
      "## 本地记账（dsh-plugin-ledger）",
      "用户在本机 DSH 有一个本地账本（" + dir + "）：CSV 事实层 + SQLite 索引 + 月报；DSH 侧边栏有「📒 个人记账」入口。",
      "当用户说「记账 / 记一笔 / 花了多少 / 本月支出 / 月报 / 查账 / 改一下那笔」等，必须用 ledger_* 工具拿数字（禁止心算）：",
      "- 记一笔：ledger_add。必填 amount（元，字符串如 \"35.5\"）或 amount_cents（整数分）；可选 txn_type（expense/income/transfer/refund，默认 expense）、occurred_at、merchant、channel、account、category、subcategory、memo、source、source_ref、txn_no、idempotency_key。",
      "- 返回 duplicate=true → 已有相同幂等键的记录，不要重复记；返回 softDuplicate=true → 把 candidates 展示给用户确认「是否重复」，用户说不是重复就带 force:true 重调 ledger_add。",
      "- 查明细：ledger_query（month/from/to/category/merchant/txn_type/q/limit）→ items + totals。汇总/构成/最大一笔：ledger_summary({month})。月报：ledger_report({month})。",
      "- 修订：ledger_revise({id, ...要改的字段})；作废：ledger_void({id, reason})。都是追加行，不改旧记录。",
      "- 分类规则：ledger_rules；微信账单 CSV 导入：ledger_import_wechat({path})。",
      "- 记账确认：截图/文本识别后先给「确认卡片」（金额 / 时间 / 商户 / 账户 / 分类），等用户确认再 ledger_add；用户直接口述「午饭 35 微信」且金额+方向+账户可确定时可免确认直接记账，再回执。",
      "- 缺字段只问一个，不要因为缺字段阻塞；分类可先按规则给建议，用户纠正后改 category_source=user。",
      "- 邮箱账单是可选开关（默认关）：用户在面板「📒 个人记账 → ⚙ 设置 → 邮箱账单识别」填邮箱地址 + 授权码并主动启用。未启用时只指引到设置，不扫描；启用后用 ledger_email_status / ledger_email_scan 查看候选，候选清单交用户到面板里确认导入，不要自动导入。",
      "- 隐私：账本只在本机 " + dir + "；识别过程中文本/图片仍会发给模型服务商。",
    ].join("\n"),
  });

  ctx.tools.register(defineTool({
    name: "ledger_add",
    description: "Record one local-ledger transaction. Returns {ok, added, id, duplicate?, softDuplicate?, candidates?}. amount is 元 (string, e.g. \"35.5\") or amount_cents integer 分. Handles strong idempotency (idempotency_key) and soft duplicates; re-call with force:true after the user confirms a soft duplicate is not a duplicate.",
    parameters: {
      amount: { type: "string", description: "金额（元），如 35.5" },
      amount_cents: { type: "number", description: "金额（分，整数）；与 amount 二选一" },
      txn_type: { type: "string", description: "expense|income|transfer|refund（默认 expense）" },
      occurred_at: { type: "string", description: "ISO 8601 或 YYYY-MM-DD；默认现在" },
      merchant: { type: "string" }, channel: { type: "string" }, account: { type: "string" },
      to_account: { type: "string" }, category: { type: "string" }, subcategory: { type: "string" },
      memo: { type: "string" }, source: { type: "string", description: "text|image|wechat|import|manual" },
      source_ref: { type: "string" }, txn_no: { type: "string" }, idempotency_key: { type: "string" },
      refund_of: { type: "string" }, status: { type: "string" }, force: { type: "boolean" },
    },
    output: OUTPUT,
    execute(args) {
      try { return Promise.resolve(core.addTransaction(dir, args)); }
      catch (e) { return Promise.resolve({ ok: false, error: String(e && e.message ? e.message : e) }); }
    },
    presentCall: (args) => WRITE("记一笔", (args.amount || args.amount_cents || "") + " " + (args.merchant || "")),
  }));

  ctx.tools.register(defineTool({
    name: "ledger_query",
    description: "Query local ledger transactions by month / date range / category / merchant / txn_type / text. Returns items and totals (amounts in 分 + amount_yuan).",
    parameters: {
      month: { type: "string", description: "YYYY-MM" }, from: { type: "string", description: "YYYY-MM-DD" },
      to: { type: "string" }, category: { type: "string" }, subcategory: { type: "string" },
      txn_type: { type: "string" }, merchant: { type: "string" }, q: { type: "string" },
      limit: { type: "number" },
    },
    output: OUTPUT,
    execute(args) { return Promise.resolve(core.queryTransactions(dir, args || {})); },
    presentCall: (args) => READ("查账", JSON.stringify(args || {})),
  }));

  ctx.tools.register(defineTool({
    name: "ledger_summary",
    description: "Monthly summary of the local ledger: net expense (=expense−refund), gross expense, refunds, income, by-category breakdown, top merchants, largest transaction, month-over-month change.",
    parameters: { month: { type: "string", description: "YYYY-MM；默认当月" } },
    output: OUTPUT,
    execute(args) {
      const m = (args && args.month) || core.shanghaiToday().slice(0, 7);
      return Promise.resolve(core.monthSummary(dir, m));
    },
    presentCall: (args) => READ("月度汇总", (args && args.month) || ""),
  }));

  ctx.tools.register(defineTool({
    name: "ledger_report",
    description: "Generate the monthly report markdown (reports/YYYY-MM.md) and return its path and full text.",
    parameters: { month: { type: "string" } },
    output: OUTPUT,
    execute(args) {
      return Promise.resolve(core.monthReport(dir, (args && args.month) || core.shanghaiToday().slice(0, 7)));
    },
    presentCall: (args) => WRITE("生成月报", (args && args.month) || ""),
  }));

  ctx.tools.register(defineTool({
    name: "ledger_revise",
    description: "Revise an existing ledger transaction (appends an op=revise row; never rewrites old rows). Pass the id plus the fields to change (amount, txn_type, occurred_at, merchant, channel, account, category, subcategory, memo, ...).",
    parameters: {
      id: { type: "string", required: true },
      amount: { type: "string" }, txn_type: { type: "string" }, occurred_at: { type: "string" },
      merchant: { type: "string" }, channel: { type: "string" }, account: { type: "string" },
      category: { type: "string" }, subcategory: { type: "string" }, memo: { type: "string" },
      status: { type: "string" }, source_ref: { type: "string" }, txn_no: { type: "string" },
    },
    output: OUTPUT,
    execute(args) {
      const a = args || {}; const changes = {};
      for (const k of Object.keys(a)) if (k !== "id" && a[k] !== undefined && a[k] !== "") changes[k] = a[k];
      try { return Promise.resolve(core.reviseTransaction(dir, String(a.id || ""), changes)); }
      catch (e) { return Promise.resolve({ ok: false, error: String(e && e.message ? e.message : e) }); }
    },
    presentCall: (args) => WRITE("修订交易", (args && args.id) || ""),
  }));

  ctx.tools.register(defineTool({
    name: "ledger_void",
    description: "Void (作废) a ledger transaction by id: appends an op=void row. Use instead of deleting.",
    parameters: { id: { type: "string", required: true }, reason: { type: "string" } },
    output: OUTPUT,
    execute(args) { return Promise.resolve(core.voidTransaction(dir, String((args || {}).id || ""), String((args || {}).reason || ""))); },
    presentCall: (args) => WRITE("作废交易", (args && args.id) || ""),
  }));

  ctx.tools.register(defineTool({
    name: "ledger_stats",
    description: "Local ledger overview: data directory, file count, entry count, date range.",
    parameters: {},
    output: OUTPUT,
    execute() { return Promise.resolve(core.ledgerStats(dir)); },
    presentCall: () => READ("账本概况", dir),
  }));

  ctx.tools.register(defineTool({
    name: "ledger_rules",
    description: "Read classification rules, or add one (action=add, match keyword, category, optional subcategory).",
    parameters: {
      action: { type: "string", description: "list（默认）| add" },
      match: { type: "string" }, category: { type: "string" }, subcategory: { type: "string" },
    },
    output: OUTPUT,
    execute(args) {
      const a = args || {};
      if (a.action === "add") {
        if (!a.match || !a.category) return Promise.resolve({ ok: false, error: "add 需要 match 和 category" });
        return Promise.resolve({ ok: true, rules: core.addRule(dir, a).rules });
      }
      return Promise.resolve({ ok: true, ...core.loadRules(dir) });
    },
    presentCall: () => READ("分类规则", ""),
  }));

  ctx.tools.register(defineTool({
    name: "ledger_import_wechat",
    description: "Import a WeChat Pay bill CSV export (微信支付账单明细). Detects the header row, maps columns, dedupes by 交易单号. Returns {ok,total,added,skipped,failed}.",
    parameters: { path: { type: "string", required: true, description: "CSV 文件绝对路径" } },
    output: OUTPUT,
    execute(args) {
      try { return Promise.resolve(core.importWechatCsv(dir, String((args || {}).path || ""))); }
      catch (e) { return Promise.resolve({ ok: false, error: String(e && e.message ? e.message : e) }); }
    },
    presentCall: (args) => WRITE("导入微信账单", (args && args.path) || ""),
  }));


  ctx.tools.register(defineTool({
    name: "ledger_email_status",
    description: "Read the optional email-statement settings status (enabled? mailbox? folders? time window?). Never returns the secret.",
    parameters: {},
    output: OUTPUT,
    execute() { return Promise.resolve({ ok: true, ...email.emailStatus(dir) }); },
    presentCall: () => READ("邮箱账单设置状态", ""),
  }));

  ctx.tools.register(defineTool({
    name: "ledger_email_scan",
    description: "Optional email statement scanner (only works after the user enabled it in the settings panel). Lists candidate bank statement emails (envelope only, no body) — the user confirms which to import in the panel. Returns {ok, candidates, scanned}.",
    parameters: {},
    output: OUTPUT,
    execute() { return email.scanEmail(dir); },
    presentCall: () => READ("扫描邮箱账单候选", ""),
  }));

  const installHttp = (httpCtx) => {
    try {
      const server = httpCtx.webServer;
      if (server && typeof server.register === "function") {
        const handler = createLedgerApi(dir);
        const routes = [
          "/api/ledger/summary", "/api/ledger/list", "/api/ledger/rules", "/api/ledger/stats",
          "/api/ledger/add", "/api/ledger/void", "/api/ledger/revise", "/api/ledger/report",
          "/api/ledger/email/settings", "/api/ledger/email/test", "/api/ledger/email/enable",
          "/api/ledger/email/disable", "/api/ledger/email/disconnect", "/api/ledger/email/options",
          "/api/ledger/email/scan", "/api/ledger/email/preview", "/api/ledger/email/import",
        ].map((p) => ({ kind: "exact", path: p, handler }));
        const install = () => routes.map((r) => server.register(r));
        if (typeof httpCtx.effect === "function") httpCtx.effect(install, "ledger: http api");
        else install();
        try { httpCtx.logger?.info?.("ledger: HTTP API 已注册 /api/ledger/*"); } catch {}
      } else {
        try { httpCtx.logger?.warn?.("ledger: webServer 服务不可用，HTTP API 未注册"); } catch {}
      }
    } catch (error) {
      try { httpCtx.logger?.warn?.("ledger: HTTP API 注册失败 " + String(error && error.message ? error.message : error)); } catch {}
    }
  };
  if (typeof ctx.inject === "function") ctx.inject(["webServer"], installHttp);
  else installHttp(ctx);
}
