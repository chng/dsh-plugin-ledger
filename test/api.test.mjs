import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLedgerApi } from "../lib/index.mjs";
import * as emailMod from "../lib/email.mjs";

function serve(dir) {
  return new Promise((resolve) => {
    const srv = http.createServer(createLedgerApi(dir));
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}
async function j(srv, method, p, body) {
  const r = await fetch("http://127.0.0.1:" + srv.address().port + p, {
    method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
}

test("HTTP API: add → summary → list → void → report", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-api-"));
  const srv = await serve(dir);
  try {
    let r = await j(srv, "POST", "/api/ledger/add", { amount: "35.5", merchant: "美团外卖", occurred_at: "2026-12-01", account: "微信" });
    assert.equal(r.status, 200); assert.equal(r.body.added, true);
    assert.equal(r.body.row.category, "餐饮");
    const id = r.body.id;

    r = await j(srv, "GET", "/api/ledger/summary?month=2026-12");
    assert.equal(r.status, 200); assert.equal(r.body.ok, true);
    assert.equal(r.body.summary.net_expense_cents, 3550);
    assert.equal(r.body.recent.length, 1);

    r = await j(srv, "GET", "/api/ledger/list?month=2026-12");
    assert.equal(r.body.count, 1);

    r = await j(srv, "POST", "/api/ledger/report", { month: "2026-12" });
    assert.equal(r.body.ok, true); assert.ok(r.body.text.includes("净支出"));

    r = await j(srv, "POST", "/api/ledger/void", { id });
    assert.equal(r.body.ok, true);
    r = await j(srv, "GET", "/api/ledger/summary?month=2026-12");
    assert.equal(r.body.summary.count, 0);
  } finally { srv.close(); }
});

test("HTTP API: 400 on bad amount", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-api2-"));
  const srv = await serve(dir);
  try {
    const r = await j(srv, "POST", "/api/ledger/add", { amount: "abc", merchant: "x" });
    assert.equal(r.status, 400); assert.equal(r.body.ok, false);
  } finally { srv.close(); }
});


test("HTTP email settings（多邮箱）: 默认无账号 → 两个账号 → 按 id 选项 / 停用 / 测试失败", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-emailapi-"));
  const srv = await serve(dir);
  try {
    let r = await j(srv, "GET", "/api/ledger/email/settings");
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.status.accounts.length, 0);
    assert.equal(r.body.status.enabled, false);
    assert.ok(r.body.defaultDomains.length > 0);

    emailMod.saveEmailSettings(dir, { accounts: [
      emailMod.normalizeAccount({ address: "a@qq.com", enabled: true }),
      emailMod.normalizeAccount({ address: "b@163.com", enabled: true }),
    ] });
    r = await j(srv, "GET", "/api/ledger/email/settings");
    assert.equal(r.body.status.accounts.length, 2);
    const id0 = r.body.status.accounts[0].id;
    const id1 = r.body.status.accounts[1].id;

    r = await j(srv, "POST", "/api/ledger/email/options", { id: id0, windowMonths: 6 });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.status.accounts.find((a) => a.id === id0).windowMonths, 6);
    assert.equal(r.body.status.accounts.find((a) => a.id === id1).windowMonths, null);

    r = await j(srv, "POST", "/api/ledger/email/disable", { id: id0 });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.status.accounts.find((a) => a.id === id0).enabled, false);
    assert.equal(r.body.status.accounts.find((a) => a.id === id1).enabled, true);

    r = await j(srv, "POST", "/api/ledger/email/test", { address: "bad-address", password: "x" });
    assert.equal(r.body.ok, false);

    await j(srv, "POST", "/api/ledger/email/disable", { id: id1 });
    r = await j(srv, "POST", "/api/ledger/email/scan", {});
    assert.equal(r.body.ok, false, "全部停用后 scan 不应去连接邮箱");
  } finally { srv.close(); }
});
