// dsh-plugin-ledger — deterministic core (no DSH dependency).
// CSV facts (append-only) + rebuildable SQLite index + dedupe + query + monthly report.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const DEFAULT_LEDGER_DIR = path.join(os.homedir(), ".dsh", "ledger");
export const SCHEMA_VERSION = "1";
export const CSV_COLUMNS = [
  "schema_version", "id", "op", "revises", "idempotency_key", "occurred_at", "tz",
  "txn_type", "amount_cents", "currency", "account", "to_account", "refund_of",
  "merchant", "channel", "category", "subcategory", "category_source", "status",
  "source", "source_ref", "txn_no", "memo", "created_at",
];
export const TXN_TYPES = ["expense", "income", "transfer", "refund"];
export const CATEGORIES = ["餐饮", "交通", "购物", "居住", "娱乐", "医疗", "教育", "人情", "其他"];

export const DEFAULT_RULES = {
  version: 1,
  categories: CATEGORIES,
  rules: [
    { match: "美团", category: "餐饮", subcategory: "外卖" },
    { match: "饿了么", category: "餐饮", subcategory: "外卖" },
    { match: "麦当劳", category: "餐饮" },
    { match: "肯德基", category: "餐饮" },
    { match: "星巴克", category: "餐饮", subcategory: "咖啡" },
    { match: "瑞幸", category: "餐饮", subcategory: "咖啡" },
    { match: "滴滴", category: "交通", subcategory: "打车" },
    { match: "地铁", category: "交通" },
    { match: "公交", category: "交通" },
    { match: "12306", category: "交通", subcategory: "火车" },
    { match: "大药房", category: "医疗", subcategory: "药品" },
    { match: "淘宝", category: "购物" },
    { match: "京东", category: "购物" },
    { match: "天猫", category: "购物" },
    { match: "拼多多", category: "购物" },
    { match: "药房", category: "医疗", subcategory: "药品" },
    { match: "医院", category: "医疗" },
    { match: "房租", category: "居住", subcategory: "房租" },
    { match: "电费", category: "居住" },
    { match: "电影", category: "娱乐" },
    { match: "健身", category: "娱乐" },
  ],
};

function p2(n) { return String(n).padStart(2, "0"); }

/** Current time in the ledger timezone (Asia/Shanghai, +08:00, no DST). */
export function shanghaiNow(now = new Date()) {
  const d = new Date(now.getTime() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19) + "+08:00";
}
export function shanghaiToday() { return shanghaiNow().slice(0, 10); }

/** Normalize a user-provided time into ISO 8601 with an explicit offset. */
export function normalizeOccurredAt(value) {
  if (value === undefined || value === null || value === "") return shanghaiNow();
  let s = String(value).trim();
  s = s.replace(/\u3000/g, " ");
  // 2026年12月23日 / 2026/12/23 / 2026.12.23
  s = s.replace(/^(\d{4})\s*[年\/.]\s*(\d{1,2})\s*[月\/.]\s*(\d{1,2})\s*日?/, (_, y, m, d) => y + "-" + p2(m) + "-" + p2(d));
  s = s.replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s + "T00:00:00+08:00";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return s + ":00+08:00";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) return s + "+08:00";
  let m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(Z|[+-]\d{2}:?\d{2})$/.exec(s);
  if (m) {
    let off = m[2];
    if (off === "Z") off = "+00:00";
    else if (/^[+-]\d{4}$/.test(off)) off = off.slice(0, 3) + ":" + off.slice(3);
    const base = m[1].length === 16 ? m[1] + ":00" : m[1];
    return base + off;
  }
  throw new Error("occurred_at 时间格式无法识别（要 ISO 8601 或 YYYY-MM-DD）: " + String(value));
}

export function dateOf(occurredAt) { return String(occurredAt).slice(0, 10); }
export function monthOf(occurredAt) { return String(occurredAt).slice(0, 7); }

/** "75.12" -> 7512 (integer cents). Never goes through float arithmetic. */
export function toCents(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("金额无效");
    value = value.toFixed(2);
  }
  let s = String(value === undefined || value === null ? "" : value).trim();
  s = s.replace(/[¥￥,，\s]/g, "");
  let negative = false;
  if (s.startsWith("-") || s.startsWith("−")) { negative = true; s = s.slice(1); }
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error("金额格式无法识别: " + String(value));
  const cents = Number(m[1]) * 100 + Number(((m[2] || "") + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error("金额必须大于 0（分）");
  return negative ? -cents : cents;
}
export function centsToYuan(cents) { return (Number(cents) / 100).toFixed(2); }

export function csvEscape(value) {
  const s = value === undefined || value === null ? "" : String(value);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
export function csvLine(row) { return CSV_COLUMNS.map((c) => csvEscape(row[c] === undefined || row[c] === null ? "" : row[c])).join(","); }

/** RFC4180-ish CSV parser (handles quotes, embedded commas/newlines). */
export function parseCsvText(text) {
  const rows = []; let cur = []; let field = ""; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") { cur.push(field); field = ""; }
    else if (ch === "\n") { cur.push(field); field = ""; rows.push(cur); cur = []; }
    else if (ch !== "\r") field += ch;
  }
  if (field.length || cur.length) { cur.push(field); rows.push(cur); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }

/** Create the ledger directory and default rule file if missing. */
export function initLedger(dir = DEFAULT_LEDGER_DIR) {
  ensureDir(dir);
  const rulesFile = path.join(dir, "rules.json");
  if (!fs.existsSync(rulesFile)) fs.writeFileSync(rulesFile, JSON.stringify(DEFAULT_RULES, null, 2));
  if (!fs.existsSync(path.join(dir, "index.db"))) rebuildIndex(dir);
  return dir;
}

export function loadRules(dir = DEFAULT_LEDGER_DIR) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, "rules.json"), "utf8")); }
  catch { return JSON.parse(JSON.stringify(DEFAULT_RULES)); }
}
export function saveRules(dir, rules) { fs.writeFileSync(path.join(dir, "rules.json"), JSON.stringify(rules, null, 2)); }
export function matchRule(rules, merchant) {
  const m = String(merchant || "");
  if (!m) return null;
  let best = null;
  for (const r of (rules.rules || [])) {
    if (!r.match || !m.includes(r.match)) continue;
    if (!best || r.match.length > best.match.length) best = r;   // 最长匹配优先
  }
  return best;
}

function listCsvFiles(dir) {
  const out = [];
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name === "attachments" || e.name === "reports" || e.name.startsWith(".")) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".csv")) out.push(p);
    }
  };
  walk(dir);
  out.sort();
  return out;
}

/** Read every CSV row under the ledger dir, in deterministic file order. */
export function readAllRows(dir = DEFAULT_LEDGER_DIR) {
  const out = []; let seq = 0;
  for (const file of listCsvFiles(dir)) {
    let text; try { text = fs.readFileSync(file, "utf8"); } catch { continue; }
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const table = parseCsvText(text);
    if (!table.length) continue;
    const header = table[0].map((s) => s.trim());
    for (let i = 1; i < table.length; i++) {
      const cells = table[i];
      if (!cells.length || (cells.length === 1 && cells[0] === "")) continue;
      const row = {};
      for (let c = 0; c < CSV_COLUMNS.length; c++) {
        const idx = header.indexOf(CSV_COLUMNS[c]);
        row[CSV_COLUMNS[c]] = idx >= 0 && idx < cells.length ? cells[idx] : "";
      }
      row.amount_cents = Number(row.amount_cents) || 0;
      row._file = path.relative(dir, file);
      row._line = i + 1;
      row._seq = seq++;
      out.push(row);
    }
  }
  return out;
}

function newerThan(a, b) {
  if ((a.created_at || "") !== (b.created_at || "")) return (a.created_at || "") > (b.created_at || "") ? 1 : -1;
  return (a._seq || 0) - (b._seq || 0);
}

/** One record per id: the latest version (by created_at); voided ones are removed. */
export function effectiveRows(rows) {
  const byId = new Map();
  for (const r of rows) {
    const prev = byId.get(r.id);
    if (!prev || newerThan(r, prev) >= 0) byId.set(r.id, r);
  }
  return Array.from(byId.values()).filter((r) => r.op !== "void").sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)) || a._seq - b._seq);
}

function publicRow(r) {
  const out = {};
  for (const c of CSV_COLUMNS) out[c] = r[c] === undefined ? "" : r[c];
  out.amount_cents = Number(r.amount_cents) || 0;
  out.amount_yuan = centsToYuan(out.amount_cents);
  return out;
}
export { publicRow };

function appendRow(dir, row) {
  const date = dateOf(row.occurred_at);
  const file = path.join(dir, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10) + ".csv");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, CSV_COLUMNS.join(",") + "\n");
  fs.appendFileSync(file, csvLine(row) + "\n");
  return file;
}

const INDEX_COLUMNS = CSV_COLUMNS.filter((c) => c !== "amount_cents");

export function rebuildIndex(dir = DEFAULT_LEDGER_DIR) {
  ensureDir(dir);
  const rows = readAllRows(dir);
  const cur = effectiveRows(rows);
  const db = new DatabaseSync(path.join(dir, "index.db"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS dedupe_ack (a TEXT NOT NULL, b TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (a, b))");
    db.exec("DROP TABLE IF EXISTS entries");
    db.exec("DROP TABLE IF EXISTS current");
    const cols = CSV_COLUMNS.map((c) => c === "amount_cents" ? "amount_cents INTEGER" : c + " TEXT").join(", ");
    db.exec("CREATE TABLE entries (_seq INTEGER PRIMARY KEY, _file TEXT, _line INTEGER, " + cols + ")");
    db.exec("CREATE TABLE current (_seq INTEGER PRIMARY KEY, _file TEXT, _line INTEGER, " + cols + ")");
    const insE = db.prepare("INSERT INTO entries (_seq,_file,_line," + CSV_COLUMNS.join(",") + ") VALUES (" + new Array(CSV_COLUMNS.length + 3).fill("?").join(",") + ")");
    for (const r of rows) insE.run(r._seq, r._file, r._line, ...CSV_COLUMNS.map((c) => c === "amount_cents" ? Number(r.amount_cents) || 0 : String(r[c] || "")));
    const insC = db.prepare("INSERT INTO current (_seq,_file,_line," + CSV_COLUMNS.join(",") + ") VALUES (" + new Array(CSV_COLUMNS.length + 3).fill("?").join(",") + ")");
    for (const r of cur) insC.run(r._seq, r._file, r._line, ...CSV_COLUMNS.map((c) => c === "amount_cents" ? Number(r.amount_cents) || 0 : String(r[c] || "")));
    db.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)");
    db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('rebuilt_at', ?)").run(shanghaiNow());
  } finally { db.close(); }
  return { entries: rows.length, current: cur.length };
}

/** Read the effective view from the SQLite index (rebuild if the db is missing). */
export function getCurrent(dir = DEFAULT_LEDGER_DIR) {
  const dbPath = path.join(dir, "index.db");
  if (!fs.existsSync(dbPath)) rebuildIndex(dir);
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare("SELECT * FROM current ORDER BY occurred_at, _seq").all().map((r) => ({ ...r, amount_cents: Number(r.amount_cents) || 0 }));
  } finally { db.close(); }
}

function ackSet(dir) {
  const out = new Set();
  try {
    const db = new DatabaseSync(path.join(dir, "index.db"));
    try { for (const r of db.prepare("SELECT a,b FROM dedupe_ack").all()) { out.add(r.a); out.add(r.b); } } finally { db.close(); }
  } catch { /* index may not exist */ }
  return out;
}
function addAck(dir, a, b) {
  const db = new DatabaseSync(path.join(dir, "index.db"));
  try {
    db.prepare("INSERT OR IGNORE INTO dedupe_ack (a,b,created_at) VALUES (?,?,?)").run(a, b, shanghaiNow());
    db.prepare("INSERT OR IGNORE INTO dedupe_ack (a,b,created_at) VALUES (?,?,?)").run(b, a, shanghaiNow());
  } finally { db.close(); }
}

export function findSoftDuplicates(current, cand) {
  const t = Date.parse(cand.occurred_at);
  const day = dateOf(cand.occurred_at);
  return current.filter((r) => {
    if (Number(r.amount_cents) !== Number(cand.amount_cents)) return false;
    if (r.txn_type !== cand.txn_type) return false;
    if (cand.account && r.account === cand.account && Math.abs(Date.parse(r.occurred_at) - t) <= 15 * 60 * 1000) return true;
    if (cand.merchant && r.merchant === cand.merchant && dateOf(r.occurred_at) === day) return true;
    return false;
  });
}

export function addTransaction(dir = DEFAULT_LEDGER_DIR, input = {}) {
  initLedger(dir);
  const txnType = TXN_TYPES.includes(input.txn_type) ? input.txn_type : "expense";
  let cents;
  if (input.amount_cents !== undefined && input.amount_cents !== null && input.amount_cents !== "") {
    cents = Number(input.amount_cents);
    if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error("amount_cents 必须是正整数（分）");
  } else {
    cents = toCents(input.amount);
    if (cents < 0) cents = -cents;
  }
  const occurred_at = normalizeOccurredAt(input.occurred_at);
  const account = String(input.account || "").trim();
  const merchant = String(input.merchant || "").trim();
  const channel = String(input.channel || "").trim();
  const day = dateOf(occurred_at);

  let category = String(input.category || "").trim();
  let subcategory = String(input.subcategory || "").trim();
  let category_source = input.category_source || "user";
  if (!category) {
    const hit = matchRule(loadRules(dir), merchant);
    if (hit) { category = hit.category; subcategory = subcategory || hit.subcategory || ""; category_source = "rule"; }
    else { category = "其他"; category_source = "llm"; }
  }

  const key = input.idempotency_key ? String(input.idempotency_key) : ("auto:" + crypto.randomUUID());
  const rows = readAllRows(dir);
  const strong = rows.find((r) => r.op === "add" && r.idempotency_key === key);
  if (strong) return { ok: true, added: false, duplicate: true, reason: "strong", key, existing: publicRow(strong) };

  const cur = effectiveRows(rows);
  const acks = ackSet(dir);
  const softLeft = findSoftDuplicates(cur, { account, amount_cents: cents, txn_type: txnType, occurred_at, merchant })
    .filter((r) => !acks.has(r.id));
  if (softLeft.length && !input.force) {
    return { ok: true, added: false, softDuplicate: true, key, candidates: softLeft.map(publicRow) };
  }

  const id = "txn-" + day.replace(/-/g, "") + "-" + crypto.randomBytes(3).toString("hex");
  const row = {
    schema_version: SCHEMA_VERSION, id, op: "add", revises: "", idempotency_key: key,
    occurred_at, tz: input.tz || "Asia/Shanghai", txn_type: txnType, amount_cents: cents,
    currency: "CNY", account, to_account: String(input.to_account || ""), refund_of: String(input.refund_of || ""),
    merchant, channel, category, subcategory, category_source,
    status: input.status === "pending" ? "pending" : "confirmed",
    source: input.source || "text", source_ref: String(input.source_ref || ""),
    txn_no: String(input.txn_no || ""), memo: String(input.memo || ""), created_at: shanghaiNow(),
  };
  appendRow(dir, row);
  rebuildIndex(dir);
  if (softLeft.length) for (const c of softLeft) addAck(dir, c.id, id);
  return { ok: true, added: true, id, row: publicRow(row) };
}

const REVISABLE = new Set(["occurred_at", "txn_type", "amount_cents", "account", "to_account", "refund_of", "merchant", "channel", "category", "subcategory", "category_source", "status", "memo", "source_ref", "txn_no"]);

export function reviseTransaction(dir, id, changes = {}) {
  initLedger(dir);
  const cur = getCurrent(dir);
  const prev = cur.find((r) => r.id === id);
  if (!prev) return { ok: false, error: "未找到交易 " + id };
  const next = { ...prev };
  for (const k of Object.keys(changes)) {
    if (k === "amount" || k === "amount_yuan") next.amount_cents = Math.abs(toCents(changes[k]));
    else if (k === "amount_cents") { const n = Number(changes[k]); if (!Number.isSafeInteger(n) || n <= 0) throw new Error("amount_cents 必须是正整数（分）"); next.amount_cents = n; }
    else if (k === "occurred_at") next.occurred_at = normalizeOccurredAt(changes[k]);
    else if (REVISABLE.has(k)) next[k] = String(changes[k] === undefined || changes[k] === null ? "" : changes[k]);
  }
  if (changes.category && !changes.category_source) next.category_source = "user";
  next.op = "revise"; next.revises = id; next.created_at = shanghaiNow(); next.schema_version = SCHEMA_VERSION;
  next.id = id;
  const row = {}; for (const c of CSV_COLUMNS) row[c] = next[c] === undefined ? "" : next[c];
  row.amount_cents = Number(row.amount_cents);
  appendRow(dir, row); rebuildIndex(dir);
  return { ok: true, id, row: publicRow(row) };
}

export function voidTransaction(dir, id, reason = "") {
  initLedger(dir);
  const prev = getCurrent(dir).find((r) => r.id === id);
  if (!prev) return { ok: false, error: "未找到交易 " + id };
  const row = {}; for (const c of CSV_COLUMNS) row[c] = prev[c] === undefined ? "" : prev[c];
  row.op = "void"; row.revises = id; row.created_at = shanghaiNow();
  row.amount_cents = Number(row.amount_cents);
  row.memo = (prev.memo ? prev.memo + " " : "") + "[作废]" + (reason ? " " + reason : "");
  appendRow(dir, row); rebuildIndex(dir);
  return { ok: true, id };
}

function sumBy(rows, type) { return rows.filter((r) => r.txn_type === type).reduce((s, r) => s + Number(r.amount_cents), 0); }
function shiftMonth(ym, delta) {
  const [y, m] = ym.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  return String(Math.floor(total / 12)) + "-" + p2((total % 12) + 1);
}

export function monthSummary(dir, month) {
  initLedger(dir);
  const cur = getCurrent(dir);
  const rows = cur.filter((r) => String(r.occurred_at).slice(0, 7) === month);
  const expense = sumBy(rows, "expense"), refund = sumBy(rows, "refund"), income = sumBy(rows, "income");
  const byCat = new Map();
  for (const r of rows) {
    if (r.txn_type !== "expense" && r.txn_type !== "refund") continue;
    const k = r.category || "其他";
    byCat.set(k, (byCat.get(k) || 0) + (r.txn_type === "expense" ? r.amount_cents : -r.amount_cents));
  }
  const byCategory = Array.from(byCat.entries()).map(([category, amount_cents]) => ({ category, amount_cents }))
    .filter((x) => x.amount_cents !== 0).sort((a, b) => b.amount_cents - a.amount_cents);
  const byMerchant = new Map();
  for (const r of rows) if (r.txn_type === "expense" && r.merchant) byMerchant.set(r.merchant, (byMerchant.get(r.merchant) || 0) + r.amount_cents);
  const topMerchants = Array.from(byMerchant.entries()).map(([merchant, amount_cents]) => ({ merchant, amount_cents }))
    .sort((a, b) => b.amount_cents - a.amount_cents).slice(0, 5);
  const expenses = rows.filter((r) => r.txn_type === "expense").sort((a, b) => b.amount_cents - a.amount_cents);
  const largest = expenses[0] ? publicRow(expenses[0]) : null;
  const prevMonth = shiftMonth(month, -1);
  const prevRows = cur.filter((r) => String(r.occurred_at).slice(0, 7) === prevMonth);
  const prevNet = sumBy(prevRows, "expense") - sumBy(prevRows, "refund");
  const net = expense - refund;
  return {
    month, net_expense_cents: net, expense_cents: expense, refund_cents: refund, income_cents: income,
    count: rows.length, by_category: byCategory, top_merchants: topMerchants, largest,
    prev_month: prevMonth, prev_net_expense_cents: prevNet,
    change_pct: prevNet > 0 ? Math.round(((net - prevNet) / prevNet) * 1000) / 10 : null,
  };
}

export function monthReport(dir, month) {
  const s = monthSummary(dir, month);
  const fmt = (c) => "¥" + centsToYuan(c);
  const L = [];
  L.push("# " + month + " 月度报告");
  L.push("");
  L.push("> 生成于 " + shanghaiNow() + " ｜ 快照（生成时口径）");
  L.push("");
  L.push("- **净支出**：" + fmt(s.net_expense_cents));
  L.push("- 毛支出：" + fmt(s.expense_cents) + " ｜ 退款：" + fmt(s.refund_cents));
  L.push("- 收入：" + fmt(s.income_cents));
  L.push("- 笔数：" + s.count);
  L.push("");
  L.push("## 分类构成");
  L.push("");
  if (s.by_category.length) {
    L.push("| 分类 | 金额 | 占比 |");
    L.push("|---|---:|---:|");
    for (const c of s.by_category) L.push("| " + c.category + " | " + fmt(c.amount_cents) + " | " + (s.net_expense_cents > 0 ? (Math.round(c.amount_cents / s.net_expense_cents * 1000) / 10) : 0) + "% |");
  } else L.push("（本月无支出）");
  L.push("");
  L.push("## Top 商户");
  L.push("");
  if (s.top_merchants.length) for (const m of s.top_merchants) L.push("- " + m.merchant + "：" + fmt(m.amount_cents));
  else L.push("（无）");
  L.push("");
  L.push("## 最大一笔");
  L.push("");
  if (s.largest) L.push("- " + s.largest.occurred_at.slice(0, 10) + " · " + s.largest.merchant + " · " + fmt(s.largest.amount_cents) + " · " + s.largest.category + "（id: " + s.largest.id + "）");
  else L.push("（无）");
  L.push("");
  L.push("## 环比");
  L.push("");
  L.push("上月（" + s.prev_month + "）净支出 " + fmt(s.prev_net_expense_cents) + " → 本月 " + fmt(s.net_expense_cents) + (s.change_pct === null ? "" : "（" + (s.change_pct >= 0 ? "+" : "") + s.change_pct + "%）"));
  L.push("");
  const text = L.join("\n") + "\n";
  fs.mkdirSync(path.join(dir, "reports"), { recursive: true });
  const f = path.join(dir, "reports", month + ".md");
  fs.writeFileSync(f, text);
  return { month, path: f, text };
}

export function queryTransactions(dir = DEFAULT_LEDGER_DIR, opts = {}) {
  initLedger(dir);
  let rows = getCurrent(dir);
  if (opts.month) rows = rows.filter((r) => String(r.occurred_at).slice(0, 7) === opts.month);
  if (opts.from) rows = rows.filter((r) => dateOf(r.occurred_at) >= opts.from);
  if (opts.to) rows = rows.filter((r) => dateOf(r.occurred_at) <= opts.to);
  if (opts.category) rows = rows.filter((r) => r.category === opts.category);
  if (opts.subcategory) rows = rows.filter((r) => r.subcategory === opts.subcategory);
  if (opts.txn_type) rows = rows.filter((r) => r.txn_type === opts.txn_type);
  if (opts.merchant) { const q = String(opts.merchant); rows = rows.filter((r) => String(r.merchant).includes(q)); }
  if (opts.q) {
    const q = String(opts.q).toLowerCase();
    rows = rows.filter((r) => [r.merchant, r.channel, r.category, r.subcategory, r.memo, r.account].join(" ").toLowerCase().includes(q));
  }
  const totals = { expense_cents: sumBy(rows, "expense"), refund_cents: sumBy(rows, "refund"), income_cents: sumBy(rows, "income"), net_expense_cents: sumBy(rows, "expense") - sumBy(rows, "refund") };
  rows = rows.slice().sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)) || b._seq - a._seq);
  const limit = Math.max(1, Math.min(Number(opts.limit) || 50, 500));
  const items = rows.slice(0, limit).map(publicRow);
  return { ok: true, count: rows.length, returned: items.length, totals, items };
}

export function ledgerStats(dir = DEFAULT_LEDGER_DIR) {
  initLedger(dir);
  const rows = readAllRows(dir), cur = getCurrent(dir);
  const dates = cur.map((r) => dateOf(r.occurred_at)).filter(Boolean).sort();
  return { dir, entries: rows.length, current: cur.length, files: listCsvFiles(dir).length, first_date: dates[0] || null, last_date: dates[dates.length - 1] || null };
}

/** Parse a WeChat Pay bill CSV export (fuzzy header detection). */
export function importWechatCsv(dir = DEFAULT_LEDGER_DIR, filePath) {
  initLedger(dir);
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  const lines = raw.split(/\r?\n/);
  const hi = lines.findIndex((l) => l.includes("交易时间") && (l.includes("金额") || l.includes("金额(元)")));
  if (hi < 0) throw new Error("找不到微信账单表头（需要含「交易时间」「金额」的行）");
  const table = parseCsvText(lines.slice(hi).join("\n"));
  const header = table[0].map((s) => s.trim());
  const col = (name) => { const i = header.indexOf(name); if (i < 0) throw new Error("微信账单缺少列：" + name); return i; };
  const iTime = col("交易时间"), iType = col("交易类型"), iParty = col("交易对方"), iGoods = header.indexOf("商品");
  const iDir = col("收/支"), iAmt = col("金额(元)"), iPay = col("支付方式"), iState = col("当前状态"), iNo = col("交易单号"), iMemo = header.indexOf("备注");
  const out = { ok: true, total: 0, added: 0, skipped: 0, failed: [] };
  for (let i = 1; i < table.length; i++) {
    const cells = table[i]; if (!cells.length || !String(cells[iTime] || "").trim()) continue;
    out.total++;
    try {
      const dirRaw = String(cells[iDir] || "").trim();
      if (dirRaw === "不计收支" || dirRaw === "/") { out.skipped++; continue; }
      const state = String(cells[iState] || "");
      if (state.includes("退款")) { out.skipped++; continue; }
      const txn_type = dirRaw === "收入" ? "income" : "expense";
      const amt = String(cells[iAmt] || "").replace(/[¥￥,，\s]/g, "");
      const txn_no = String(cells[iNo] || "").trim();
      const r = addTransaction(dir, {
        amount: amt, txn_type,
        occurred_at: String(cells[iTime]).trim(),
        merchant: String(cells[iParty] || "").trim(),
        channel: String(cells[iType] || "").trim(),
        account: String(cells[iPay] || "").trim(),
        txn_no,
        memo: String((iGoods >= 0 ? cells[iGoods] : "") || (iMemo >= 0 ? cells[iMemo] : "") || "").trim(),
        source: "import", source_ref: filePath,
        idempotency_key: "wechat:" + (txn_no || ("row:" + i)),
      });
      if (r.added) out.added++; else out.skipped++;
    } catch (e) { out.failed.push({ line: i + 1, error: String(e.message || e) }); }
  }
  return out;
}

export function addRule(dir, rule) {
  const rules = loadRules(dir);
  rules.rules = rules.rules || [];
  rules.rules.unshift({ match: String(rule.match || ""), category: String(rule.category || "其他"), ...(rule.subcategory ? { subcategory: String(rule.subcategory) } : {}) });
  saveRules(dir, rules);
  return rules;
}
