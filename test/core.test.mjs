import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as core from "../lib/core.mjs";

function tmpLedger() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ledger-test-"));
}

test("toCents: 字符串 -> 整数分；不会出现浮点误差", () => {
  assert.equal(core.toCents("75.12"), 7512);
  assert.equal(core.toCents("0.1"), 10);
  assert.equal(core.toCents("¥1,234.5"), 123450);
  assert.equal(core.toCents("−4.00"), -400);
  assert.equal(core.toCents(35), 3500);
  assert.equal(core.centsToYuan(7512), "75.12");
  assert.throws(() => core.toCents("0"));
  assert.throws(() => core.toCents("abc"));
});

test("normalizeOccurredAt: 多种格式归一化，带偏移", () => {
  assert.equal(core.normalizeOccurredAt("2026-12-23"), "2026-12-23T00:00:00+08:00");
  assert.equal(core.normalizeOccurredAt("2026-12-23 10:35:24"), "2026-12-23T10:35:24+08:00");
  assert.equal(core.normalizeOccurredAt("2026年12月12日 14:32:32"), "2026-12-12T14:32:32+08:00");
  assert.equal(core.normalizeOccurredAt("2026-12-23T10:35:24+0800"), "2026-12-23T10:35:24+08:00");
  assert.throws(() => core.normalizeOccurredAt("昨天"));
});

test("CSV 转义与解析往返", () => {
  const row = { schema_version: "1", id: "x", memo: '含逗号, 引号"和\n换行' };
  const line = core.csvLine(row);
  const t = core.parseCsvText(line + "\n");
  assert.equal(t.length, 1);
  assert.equal(t[0][core.CSV_COLUMNS.indexOf("memo")], row.memo);
});

test("add → getCurrent；默认分类走规则；金额写盘为整数分", () => {
  const dir = tmpLedger();
  core.initLedger(dir);
  const r = core.addTransaction(dir, { amount: "35.50", merchant: "美团外卖", occurred_at: "2026-12-01T12:00:00+08:00", account: "微信" });
  assert.equal(r.ok, true); assert.equal(r.added, true);
  assert.equal(r.row.category, "餐饮");
  assert.equal(r.row.category_source, "rule");
  assert.equal(r.row.amount_cents, 3550);
  const cur = core.getCurrent(dir);
  assert.equal(cur.length, 1);
  assert.equal(cur[0].amount_cents, 3550);
  const f = path.join(dir, "2026", "12", "01.csv");
  assert.ok(fs.existsSync(f));
  const text = fs.readFileSync(f, "utf8");
  assert.ok(text.includes("3550"));
});

test("强幂等键命中 → 不写入", () => {
  const dir = tmpLedger();
  const a = core.addTransaction(dir, { amount: "75.12", merchant: "示例药房", source: "image", idempotency_key: "sha256:abc" });
  assert.equal(a.added, true);
  const b = core.addTransaction(dir, { amount: "75.12", merchant: "示例药房", source: "image", idempotency_key: "sha256:abc" });
  assert.equal(b.added, false); assert.equal(b.duplicate, true);
  assert.equal(core.getCurrent(dir).length, 1);
});

test("软去重：同商户同金额同日 → 提示；force 后写入并 ack，之后不再提示", () => {
  const dir = tmpLedger();
  core.addTransaction(dir, { amount: "4.00", merchant: "示例菜店", occurred_at: "2026-12-12T14:32:32+08:00" });
  const s = core.addTransaction(dir, { amount: "4.00", merchant: "示例菜店", occurred_at: "2026-12-12T18:00:00+08:00" });
  assert.equal(s.added, false); assert.equal(s.softDuplicate, true);
  assert.equal(s.candidates.length, 1);
  const f = core.addTransaction(dir, { amount: "4.00", merchant: "示例菜店", occurred_at: "2026-12-12T18:00:00+08:00", force: true });
  assert.equal(f.added, true);
  assert.equal(core.getCurrent(dir).length, 2);
  const again = core.addTransaction(dir, { amount: "4.00", merchant: "示例菜店", occurred_at: "2026-12-12T19:00:00+08:00" });
  assert.equal(again.added, true, "ack 之后同样候选不应再提示");
});

test("revise / void：追加新行，不改写；current 反映最新版本", () => {
  const dir = tmpLedger();
  const a = core.addTransaction(dir, { amount: "10.00", merchant: "测试商户", occurred_at: "2026-12-01T10:00:00+08:00" });
  const r = core.reviseTransaction(dir, a.id, { amount: "12.50", category: "交通" });
  assert.equal(r.ok, true);
  assert.equal(r.row.op, "revise");
  assert.equal(r.row.revises, a.id);
  let cur = core.getCurrent(dir);
  assert.equal(cur.length, 1);
  assert.equal(cur[0].amount_cents, 1250);
  assert.equal(cur[0].category, "交通");
  assert.equal(cur[0].category_source, "user");
  const v = core.voidTransaction(dir, a.id, "记错了");
  assert.equal(v.ok, true);
  cur = core.getCurrent(dir);
  assert.equal(cur.length, 0);
  // 文件里应该有 3 行事件（add + revise + void），事实层 append-only
  const all = core.readAllRows(dir);
  assert.equal(all.length, 3);
});

test("monthSummary 口径：净支出 = expense − refund；transfer 不计；income 单列", () => {
  const dir = tmpLedger();
  core.addTransaction(dir, { amount: "100.00", occurred_at: "2026-12-02T10:00:00+08:00", merchant: "商店A", category: "购物" });
  core.addTransaction(dir, { amount: "30.00", occurred_at: "2026-12-03T10:00:00+08:00", merchant: "商店B", category: "购物", txn_type: "refund" });
  core.addTransaction(dir, { amount: "200.00", occurred_at: "2026-12-04T10:00:00+08:00", merchant: "工资", txn_type: "income", category: "其他" });
  core.addTransaction(dir, { amount: "50.00", occurred_at: "2026-12-05T10:00:00+08:00", merchant: "还信用卡", txn_type: "transfer", account: "银行", to_account: "信用卡" });
  const s = core.monthSummary(dir, "2026-12");
  assert.equal(s.expense_cents, 10000);
  assert.equal(s.refund_cents, 3000);
  assert.equal(s.net_expense_cents, 7000);
  assert.equal(s.income_cents, 20000);
  assert.equal(s.count, 4);
  assert.equal(s.by_category[0].category, "购物");
  assert.equal(s.by_category[0].amount_cents, 7000);
});

test("月报 md 写入 reports/YYYY-MM.md，含净支出与环比", () => {
  const dir = tmpLedger();
  core.addTransaction(dir, { amount: "100.00", occurred_at: "2026-11-10T10:00:00+08:00", merchant: "A" });
  core.addTransaction(dir, { amount: "60.00", occurred_at: "2026-12-10T10:00:00+08:00", merchant: "B" });
  const r = core.monthReport(dir, "2026-12");
  assert.ok(fs.existsSync(r.path));
  assert.ok(r.text.includes("净支出"));
  assert.ok(r.text.includes("2026-11"));
  const s = core.monthSummary(dir, "2026-12");
  assert.equal(s.prev_net_expense_cents, 10000);
  assert.equal(s.change_pct, -40);
});

test("queryTransactions：按月份/分类/商户/q 过滤", () => {
  const dir = tmpLedger();
  core.addTransaction(dir, { amount: "12.00", occurred_at: "2026-12-01T10:00:00+08:00", merchant: "星巴克", category: "餐饮" });
  core.addTransaction(dir, { amount: "8.00", occurred_at: "2026-12-02T10:00:00+08:00", merchant: "地铁", category: "交通" });
  core.addTransaction(dir, { amount: "5.00", occurred_at: "2026-11-02T10:00:00+08:00", merchant: "地铁", category: "交通" });
  assert.equal(core.queryTransactions(dir, { month: "2026-12" }).count, 2);
  assert.equal(core.queryTransactions(dir, { category: "交通" }).count, 2);
  assert.equal(core.queryTransactions(dir, { merchant: "星巴" }).count, 1);
  assert.equal(core.queryTransactions(dir, { q: "地铁" }).count, 2);
});

test("索引可全量重建，与直接读 CSV 一致", () => {
  const dir = tmpLedger();
  core.addTransaction(dir, { amount: "1.00", merchant: "a" });
  core.addTransaction(dir, { amount: "2.00", merchant: "b" });
  const before = core.getCurrent(dir).length;
  fs.unlinkSync(path.join(dir, "index.db"));
  const after = core.getCurrent(dir).length;
  assert.equal(after, before);
  assert.equal(core.getCurrent(dir)[0].merchant, "a");
});

test("微信账单 CSV 导入：映射 + 交易单号幂等 + 跳过不计收支", () => {
  const dir = tmpLedger();
  const fixture = path.join(import.meta.dirname, "fixtures", "wechat-sample.csv");
  const a = core.importWechatCsv(dir, fixture);
  assert.equal(a.total, 4);
  assert.equal(a.added, 3);
  assert.equal(a.skipped, 1);
  const cur = core.getCurrent(dir);
  assert.equal(cur.length, 3);
  const med = cur.find((r) => r.merchant.includes("示例药房"));
  assert.equal(med.amount_cents, 7512);
  assert.equal(med.txn_no, "10000000000000000000000000000011");
  assert.equal(med.source, "import");
  assert.equal(med.category, "医疗");
  const b = core.importWechatCsv(dir, fixture);
  assert.equal(b.added, 0);
  assert.equal(core.getCurrent(dir).length, 3);
});
