import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { apply } from "../lib/index.mjs";

function fakeCtx() {
  const tools = []; const sections = [];
  return {
    tools, sections,
    ctx: { systemPrompt: { section: (s) => sections.push(s) }, tools: { register: (t) => tools.push(t) }, inject: () => {} },
  };
}

test("插件 apply 注册了 11 个 ledger_* 工具与 systemPrompt", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-apply-"));
  const { tools, sections, ctx } = fakeCtx();
  apply(ctx, { ledgerDir: dir });
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["ledger_add","ledger_email_scan","ledger_email_status","ledger_import_wechat","ledger_query","ledger_report","ledger_revise","ledger_rules","ledger_stats","ledger_summary","ledger_void"]);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, "tool:ledger");
  assert.ok(sections[0].text.includes("ledger_add"));
  for (const t of tools) assert.equal(typeof t.execute, "function");
});

test("工具 execute：ledger_add → ledger_query → ledger_summary → ledger_void", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-tool-"));
  const { tools, ctx } = fakeCtx();
  apply(ctx, { ledgerDir: dir });
  const get = (n) => tools.find((t) => t.name === n);
  const a = await get("ledger_add").execute({ amount: "12.5", merchant: "星巴克", occurred_at: "2026-12-01" });
  assert.equal(a.added, true);
  assert.equal(a.row.category, "餐饮");
  assert.equal(a.row.subcategory, "咖啡");
  const q = await get("ledger_query").execute({ month: "2026-12" });
  assert.equal(q.count, 1);
  const s = await get("ledger_summary").execute({ month: "2026-12" });
  assert.equal(s.net_expense_cents, 1250);
  const r = await get("ledger_revise").execute({ id: a.id, amount: "13" });
  assert.equal(r.ok, true);
  const s2 = await get("ledger_summary").execute({ month: "2026-12" });
  assert.equal(s2.net_expense_cents, 1300);
  const v = await get("ledger_void").execute({ id: a.id });
  assert.equal(v.ok, true);
  const s3 = await get("ledger_summary").execute({ month: "2026-12" });
  assert.equal(s3.count, 0);
});

test("工具 execute：坏金额返回 ok:false 而不是抛出", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-tool2-"));
  const { tools, ctx } = fakeCtx();
  apply(ctx, { ledgerDir: dir });
  const r = await tools.find((t) => t.name === "ledger_add").execute({ amount: "abc" });
  assert.equal(r.ok, false);
});
