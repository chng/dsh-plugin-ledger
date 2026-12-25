import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as email from "../lib/email.mjs";
import * as core from "../lib/core.mjs";

function tmpLedger() { return fs.mkdtempSync(path.join(os.tmpdir(), "ledger-email-")); }

test("detectProvider：QQ/163/Gmail/未知", () => {
  assert.equal(email.detectProvider("me@qq.com").key, "qq");
  assert.equal(email.detectProvider("me@163.com").host, "imap.163.com");
  assert.equal(email.detectProvider("me@gmail.com").host, "imap.gmail.com");
  assert.equal(email.detectProvider("me@mycorp.example").key, "custom");
});

test("settings（多邮箱 v2）：默认无账号；v1 旧平面设置自动迁移；secret 不落在 status", () => {
  const dir = tmpLedger(); core.initLedger(dir);
  const s0 = email.loadEmailSettings(dir);
  assert.equal(s0.accounts.length, 0);
  assert.equal(email.emailStatus(dir).accounts.length, 0);

  fs.writeFileSync(path.join(dir, "email-settings.json"), JSON.stringify({ enabled: true, address: "me@qq.com", folders: ["INBOX"], windowMonths: null, allowedSenders: ["cmbchina.com"] }));
  const s1 = email.loadEmailSettings(dir);
  assert.equal(s1.accounts.length, 1);
  assert.equal(s1.accounts[0].address, "me@qq.com");
  assert.equal(s1.accounts[0].enabled, true);
  assert.equal(s1.accounts[0].windowMonths, null);
  assert.ok(s1.accounts[0].allowedSenders.includes("citiccard.com"), "非自定义白名单自动合并新默认域名");

  email.setEmailSecret(dir, "me@qq.com", "authcode-xyz");
  const st = email.emailStatus(dir);
  assert.equal(st.accounts[0].hasSecret, true);
  assert.ok(!JSON.stringify(st).includes("authcode-xyz"));
  const raw = fs.readFileSync(path.join(dir, ".secrets.json"), "utf8");
  assert.ok(raw.includes("authcode-xyz"));
  assert.equal(fs.statSync(path.join(dir, ".secrets.json")).mode & 0o777, 0o600);

  email.saveEmailSettings(dir, { accounts: [...email.loadEmailSettings(dir).accounts, email.normalizeAccount({ address: "work@163.com", enabled: false })] });
  const st2 = email.emailStatus(dir);
  assert.equal(st2.accounts.length, 2);
  assert.equal(st2.enabled, true);
  assert.equal(st2.accounts.find((a) => a.address === "work@163.com").hasSecret, false);

  email.deleteEmailSecret(dir, "me@qq.com");
  assert.equal(email.getEmailSecret(dir, "me@qq.com"), null);
});

test("senderAllowed / subjectLooksLikeStatement 过滤", () => {
  assert.equal(email.senderAllowed("noreply@cmbchina.com", ["cmbchina.com"]), true);
  assert.equal(email.senderAllowed("x@mail.cmbchina.com", ["cmbchina.com"]), true);
  assert.equal(email.senderAllowed("x@evilcmbchina.com", ["cmbchina.com"]), false);
  assert.equal(email.subjectLooksLikeStatement("招商银行信用卡电子账单"), true);
  assert.equal(email.subjectLooksLikeStatement("生日快乐"), false);
});

function fakeClient(folders) {
  return {
    mailbox: null, _cur: [],
    async mailboxOpen(p) { this.mailbox = { path: p, exists: (folders[p] || []).length }; this._cur = folders[p] || []; return this.mailbox; },
    async *fetch() { for (const m of this._cur) yield m; },
  };
}

function msg(uid, opts = {}) {
  return {
    uid, size: 1000,
    envelope: { from: [{ address: opts.from || "noreply@cmbchina.com", name: "招商银行" }], subject: opts.subject || "招商银行信用卡电子账单", messageId: "<m" + uid + "@cmbchina.com>", date: new Date(opts.date || "2026-12-20T00:00:00Z") },
    internalDate: new Date(opts.date || "2026-12-20T00:00:00Z"),
    bodyStructure: { childNodes: [{ type: "application", subtype: "pdf", disposition: "attachment", filename: "statement.pdf", size: 1234 }] },
  };
}

test("candidateFromMessage：银行域名 + 账单主题 → 候选；带附件名", () => {
  const c = email.candidateFromMessage(msg(1), "INBOX", ["cmbchina.com"]);
  assert.equal(c.uid, 1);
  assert.equal(c.messageId, "m1@cmbchina.com");
  assert.equal(c.attachments[0].filename, "statement.pdf");
  assert.equal(email.candidateFromMessage(msg(2, { from: "a@spam.com" }), "INBOX", ["cmbchina.com"]), null);
  assert.equal(email.candidateFromMessage(msg(3, { subject: "生日祝福" }), "INBOX", ["cmbchina.com"]), null);
});

test("scanWithClient：时间窗默认不限（2020 年邮件也算）；设 6 个月则筛掉旧邮件", async () => {
  const settings = { folders: ["INBOX"], allowedSenders: ["cmbchina.com"], windowMonths: null };
  const client = fakeClient({ INBOX: [msg(1, { date: "2020-01-15T00:00:00Z" }), msg(2), msg(3, { from: "spam@x.com" })] });
  const r = await email.scanWithClient(client, settings);
  assert.equal(r.scanned, 3);
  assert.equal(r.candidateCount, 3, "白名单 2 封 + 非白名单但有「账单」主题的 1 封（unlisted）");
  assert.equal(r.whitelistedCount, 2);
  assert.equal(r.unlistedCount, 1);
  assert.equal(r.candidates.find((c) => c.uid === 3).whitelisted, false);
  const r2 = await email.scanWithClient(fakeClient({ INBOX: [msg(1, { date: "2020-01-15T00:00:00Z" }), msg(2)] }), { ...settings, windowMonths: 6 });
  assert.equal(r2.candidateCount, 1, "6 个月时间窗筛掉 2020 年的");
});

test("parseStatementLines：识别日期/商户/金额、退款、跳过合计行；findStatementTotal", () => {
  const text = [
    "招商银行信用卡 电子账单",
    "账单周期 2026-11-26 至 2026-12-25",
    "本期应还金额： ¥1,234.56",
    "交易日 记账日 交易摘要 交易金额",
    "2026-12-01 2026-12-02 示例药房（示例店） 75.12",
    "2026-12-03 2026-12-04 美团外卖 35.50",
    "2026-12-05 退款 -59.90 退款",
    "本期消费合计 110.62",
  ].join("\n");
  const p = email.parseStatementLines(text);
  assert.equal(p.rows.length, 3);
  assert.equal(p.rows[0].occurred_at, "2026-12-01");
  assert.equal(p.rows[0].amount_cents, 7512);
  assert.ok(p.rows[0].merchant.includes("示例药房"));
  assert.equal(p.rows[1].merchant, "美团外卖");
  assert.equal(p.rows[2].txn_type, "refund");
  assert.equal(email.findStatementTotal(text), 123456);
});

test("parseStatementCsvText：CSV 账单列映射 + 收入", () => {
  const csv = ["交易日期,交易摘要,交易金额,收/支", "2026-12-01,美团外卖,35.50,支出", "2026-12-02,退款,-5.00,收入"].join("\n");
  const r = email.parseStatementCsvText(csv);
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].amount_cents, 3550);
  assert.equal(r.rows[1].txn_type, "income");
});

test("parseStatementBuffer：HTML 账单文本走 htmlToText + 行解析", async () => {
  const html = "<html><body><table><tr><td>2026-12-10</td><td>星巴克</td><td>32.00</td></tr></table></body></html>";
  const r = await email.parseStatementBuffer({ filename: "stmt.html", contentType: "text/html", buffer: Buffer.from(html) });
  assert.equal(r.ok, true);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].amount_cents, 3200);
  assert.equal(r.rows[0].merchant, "星巴克");
});

test("emailRowKey 确定且不同 index 不同", () => {
  const row = { occurred_at: "2026-12-01", amount_cents: 7512, merchant: "药房" };
  assert.equal(email.emailRowKey("m1@x", row, 0), email.emailRowKey("m1@x", row, 0));
  assert.notEqual(email.emailRowKey("m1@x", row, 0), email.emailRowKey("m1@x", row, 1));
  assert.ok(email.emailRowKey("m1@x", row, 0).startsWith("email:m1@x:"));
});

test("importEmailRows：写入 source=email，重复导入幂等跳过", async () => {
  const dir = tmpLedger(); core.initLedger(dir);
  const messageId = "m1@cmbchina.com";
  const rows = [
    { index: 0, occurred_at: "2026-12-01", merchant: "美团外卖", amount_cents: 3550, txn_type: "expense" },
    { index: 1, occurred_at: "2026-12-02", merchant: "示例药房", amount_cents: 7512, txn_type: "expense" },
  ];
  const r = await email.importEmailRows(dir, { items: [{ messageId, rows }] });
  assert.equal(r.added, 2);
  const cur = core.getCurrent(dir);
  assert.equal(cur.length, 2);
  assert.equal(cur[0].source, "email");
  assert.equal(cur[0].source_ref, "email:" + messageId);
  const r2 = await email.importEmailRows(dir, { items: [{ messageId, rows }] });
  assert.equal(r2.added, 0);
  assert.equal(r2.duplicate, 2);
  assert.equal(core.getCurrent(dir).length, 2);
  const st = email.loadScanState(dir);
  assert.ok(st.importedMessageIds.includes(messageId));
});

test("saveEmailOptions：按账号 id 保存 windowMonths / folders（多邮箱互不影响）", () => {
  const dir = tmpLedger(); core.initLedger(dir);
  email.saveEmailSettings(dir, { accounts: [
    email.normalizeAccount({ address: "me@qq.com", enabled: true }),
    email.normalizeAccount({ address: "work@163.com", enabled: true }),
  ] });
  const ids = email.loadEmailSettings(dir).accounts.map((a) => a.id);
  email.saveEmailOptions(dir, { id: ids[0], windowMonths: 6, folders: ["INBOX", "账单"] });
  assert.equal(email.loadEmailSettings(dir).accounts[0].windowMonths, 6);
  assert.deepEqual(email.loadEmailSettings(dir).accounts[0].folders, ["INBOX", "账单"]);
  assert.equal(email.loadEmailSettings(dir).accounts[1].windowMonths, null);
  email.saveEmailOptions(dir, { id: ids[0], windowMonths: null });
  assert.equal(email.loadEmailSettings(dir).accounts[0].windowMonths, null);
});


import PDFDocument from "pdfkit";
function makePdf(lines) {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: "A4", margin: 50 });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.fontSize(11);
    for (const l of lines) doc.text(l);
    doc.end();
  });
}

test("PDF 文本层解析：pdfjs-dist 读出文本 → 行解析", async () => {
  const buf = await makePdf([
    "Credit Card Statement 2026-12",
    "2026-12-01 Starbucks 32.00",
    "2026-12-02 Luckin Coffee 9.90",
    "Total 41.90",
  ]);
  const r = await email.parseStatementBuffer({ filename: "statement.pdf", contentType: "application/pdf", buffer: buf });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.equal(r.kind, "pdf");
  const rows = r.rows;
  assert.equal(rows.length, 2, JSON.stringify(rows));
  assert.equal(rows[0].occurred_at, "2026-12-01");
  assert.equal(rows[0].amount_cents, 3200);
  assert.equal(rows[1].amount_cents, 990);
});


test("默认白名单含中信信用卡 citiccard.com；不含证券公司 bocigroup.com", () => {
  assert.ok(email.DEFAULT_BANK_DOMAINS.includes("citiccard.com"));
  assert.ok(!email.DEFAULT_BANK_DOMAINS.includes("bocigroup.com"));
  const m = msg(9, { from: "citiccard@bill.citiccard.com", subject: "中信银行信用卡电子账单" });
  assert.ok(email.candidateFromMessage(m, "INBOX", email.DEFAULT_BANK_DOMAINS));
  const u = email.unlistedCandidateFromMessage(msg(10, { from: "a@unknown-sender.test" }), "INBOX");
  assert.equal(u.whitelisted, false);
  assert.equal(u.uid, 10);
});

test("parseStatementSummary：中信信用卡汇总账单（无逐笔）→ 总额/最低/到期日/周期/卡尾号", async () => {
  const text = [
    "感谢您使用中信银行信用卡， 2026年12月 账单已产生，记录了您 2026年11月19日 至 2026年12月18日 账户变动信息。",
    "本期应还款总额",
    "",
    "CNY 374.57",
    "本期最低还款额",
    "CNY 18.73",
    "到期还款日： 2027年01月06日",
    "6226-89**-****-2755",
    "【卡片账单金额明细】",
  ].join("\n");
  const s = email.parseStatementSummary(text);
  assert.equal(s.total_due_cents, 37457);
  assert.equal(s.min_payment_cents, 1873);
  assert.equal(s.due_date, "2027-01-06");
  assert.equal(s.period_start, "2026-11-19");
  assert.equal(s.period_end, "2026-12-18");
  assert.equal(s.card_last4, "2755");
  assert.equal(s.statement_month, "2026-12");
  const p = await email.parseStatementBuffer({ filename: "email-body.txt", contentType: "text/plain", buffer: Buffer.from(text) });
  assert.equal(p.ok, true);
  assert.equal(p.rows.length, 0, "汇总账单没有逐笔明细");
  assert.equal(p.summary.total_due_cents, 37457);
});
