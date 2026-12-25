// dsh-plugin-ledger — email statement ingestion (opt-in).
// Settings (non-secret) -> ~/.dsh/ledger/email-settings.json
// Secrets -> ~/.dsh/ledger/.secrets.json (0600; this macOS sandbox has no usable Keychain CLI)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import * as core from "./core.mjs";

export const DEFAULT_BANK_DOMAINS = [
  "cmbchina.com", "icbc.com.cn", "ccb.com", "bankcomm.com", "boc.cn", "abchina.com",
  "psbc.com", "citicbank.com", "cib.com.cn", "spdb.com.cn", "cmbc.com.cn", "pingan.com",
  "cgbchina.com.cn", "hxb.com.cn", "bankofshanghai.com", "bankofbeijing.com.cn",
  "citiccard.com", "cebbank.com",
];

export const EMAIL_PROVIDERS = {
  qq: { label: "QQ 邮箱", host: "imap.qq.com", port: 993, domains: ["qq.com", "foxmail.com"] },
  "163": { label: "163 邮箱", host: "imap.163.com", port: 993, domains: ["163.com"] },
  "126": { label: "126 邮箱", host: "imap.126.com", port: 993, domains: ["126.com"] },
  gmail: { label: "Gmail", host: "imap.gmail.com", port: 993, domains: ["gmail.com", "googlemail.com"] },
  outlook: { label: "Outlook", host: "outlook.office365.com", port: 993, domains: ["outlook.com", "hotmail.com", "live.com"] },
  icloud: { label: "iCloud", host: "imap.mail.me.com", port: 993, domains: ["icloud.com", "me.com"] },
};

export const EMAIL_SETTINGS_VERSION = 2;

function nowIso() { return core.shanghaiNow(); }
function emailSettingsFile(dir) { return path.join(dir, "email-settings.json"); }
function scanStateFile(dir) { return path.join(dir, "email-scan-state.json"); }
function secretsFile(dir) { return path.join(dir, ".secrets.json"); }
function importsDir(dir) { return path.join(dir, "email-imports"); }

export function detectProvider(address) {
  const a = String(address || "").toLowerCase().trim();
  const dom = a.split("@")[1] || "";
  for (const k of Object.keys(EMAIL_PROVIDERS)) {
    if (EMAIL_PROVIDERS[k].domains.includes(dom)) return { key: k, ...EMAIL_PROVIDERS[k] };
  }
  return { key: "custom", label: "自定义", host: "", port: 993 };
}

export function accountIdFor(address) {
  return "mb-" + crypto.createHash("sha1").update(String(address || "").toLowerCase()).digest("hex").slice(0, 8);
}

/** 一个邮箱账号的规范化（多邮箱 v2）。 */
export function normalizeAccount(a = {}) {
  const address = String(a.address || "").toLowerCase().trim();
  const prov = detectProvider(address);
  const providerKey = a.provider && EMAIL_PROVIDERS[a.provider] ? a.provider : (a.host ? "custom" : prov.key);
  const host = String(a.host || "") || (providerKey === "custom" ? "" : prov.host);
  let allowed = Array.isArray(a.allowedSenders) ? a.allowedSenders.slice() : DEFAULT_BANK_DOMAINS.slice();
  if (!allowed.length) allowed = DEFAULT_BANK_DOMAINS.slice();
  if (!a.allowedSendersCustomized) allowed = Array.from(new Set([...allowed, ...DEFAULT_BANK_DOMAINS]));
  return {
    id: a.id || accountIdFor(address),
    label: a.label || "",
    enabled: !!a.enabled,
    address,
    provider: providerKey,
    host,
    port: Number(a.port) || 993,
    secure: a.secure !== false,
    folders: Array.isArray(a.folders) && a.folders.length ? a.folders : ["INBOX"],
    windowMonths: a.windowMonths === undefined ? null : a.windowMonths,
    allowedSenders: allowed,
    allowedSendersCustomized: !!a.allowedSendersCustomized,
    addedAt: a.addedAt || nowIso(),
    lastScanAt: a.lastScanAt || null,
    lastCandidateCount: Number(a.lastCandidateCount) || 0,
  };
}

/** 读设置：兼容 v1 单邮箱平面结构 → 自动迁移成 accounts[1]。 */
export function loadEmailSettings(dir) {
  let j = {};
  try { j = JSON.parse(fs.readFileSync(emailSettingsFile(dir), "utf8")); } catch { j = {}; }
  if (j && Array.isArray(j.accounts)) {
    return { version: EMAIL_SETTINGS_VERSION, accounts: j.accounts.map((a) => normalizeAccount(a)), autoCheck: !!j.autoCheck, autoCheckDay: j.autoCheckDay || 5, updatedAt: j.updatedAt || "" };
  }
  if (j && j.address) {
    const acc = normalizeAccount({
      id: accountIdFor(j.address), enabled: !!j.enabled, address: j.address, provider: j.provider, host: j.host, port: j.port,
      secure: j.secure !== false, folders: j.folders, windowMonths: j.windowMonths === undefined ? null : j.windowMonths,
      allowedSenders: j.allowedSenders, allowedSendersCustomized: !!j.allowedSendersCustomized,
    });
    return { version: EMAIL_SETTINGS_VERSION, accounts: [acc], autoCheck: !!j.autoCheck, autoCheckDay: j.autoCheckDay || 5, updatedAt: j.updatedAt || "" };
  }
  return { version: EMAIL_SETTINGS_VERSION, accounts: [], autoCheck: false, autoCheckDay: 5, updatedAt: "" };
}

export function saveEmailSettings(dir, settings) {
  const out = { version: EMAIL_SETTINGS_VERSION, accounts: (settings.accounts || []).map((a) => normalizeAccount(a)), autoCheck: !!settings.autoCheck, autoCheckDay: settings.autoCheckDay || 5, updatedAt: nowIso() };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(emailSettingsFile(dir), JSON.stringify(out, null, 2));
  return out;
}

// ---- secrets (file, 0600). Keychain CLI is broken in this environment. ----
function readSecrets(dir) { try { return JSON.parse(fs.readFileSync(secretsFile(dir), "utf8")); } catch { return {}; } }
function writeSecrets(dir, o) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(secretsFile(dir), JSON.stringify(o, null, 2), { mode: 0o600 });
  try { fs.chmodSync(secretsFile(dir), 0o600); } catch {}
}
export function setEmailSecret(dir, address, secret) {
  const m = readSecrets(dir); m["email:" + String(address).toLowerCase()] = String(secret); writeSecrets(dir, m);
}
export function getEmailSecret(dir, address) {
  if (!address) return null;
  return readSecrets(dir)["email:" + String(address).toLowerCase()] || null;
}
export function deleteEmailSecret(dir, address) {
  const m = readSecrets(dir); delete m["email:" + String(address).toLowerCase()]; writeSecrets(dir, m);
}

export function loadScanState(dir) {
  try {
    return { lastScanAt: null, lastCandidateCount: 0, importedMessageIds: [], ...JSON.parse(fs.readFileSync(scanStateFile(dir), "utf8")) };
  } catch { return { lastScanAt: null, lastCandidateCount: 0, importedMessageIds: [] }; }
}
function saveScanState(dir, st) { fs.writeFileSync(scanStateFile(dir), JSON.stringify(st, null, 2)); }

export function emailStatus(dir) {
  const s = loadEmailSettings(dir);
  const st = loadScanState(dir);
  const accounts = s.accounts.map((a) => ({ ...a, hasSecret: !!getEmailSecret(dir, a.address) }));
  return {
    version: EMAIL_SETTINGS_VERSION,
    accounts,
    accountCount: accounts.length,
    enabled: accounts.some((a) => a.enabled),
    autoCheck: !!s.autoCheck, autoCheckDay: s.autoCheckDay || 5,
    lastScanAt: st.lastScanAt || null, lastCandidateCount: st.lastCandidateCount || 0,
  };
}

function makeImapClient(settings, password) {
  return new ImapFlow({
    host: settings.host, port: Number(settings.port) || 993, secure: settings.secure !== false,
    auth: { user: settings.address, pass: password }, logger: false,
  });
}

function normalizeImapError(e) {
  const m = String(e && e.message ? e.message : e);
  if (/auth|login|password|credential|invalid/i.test(m)) return "登录失败：邮箱地址或授权码不对（授权码不是登录密码）";
  return "连接失败：" + m;
}

export async function testEmailConnection(dir, opts = {}) {
  const address = String(opts.address || "").trim().toLowerCase();
  const password = String(opts.password || "");
  if (!/^[^@\s]+@[^@\s]+$/.test(address)) return { ok: false, error: "请填正确的邮箱地址" };
  if (!password) return { ok: false, error: "请填授权码" };
  const prov = opts.host ? { key: opts.provider || "custom", host: opts.host, port: Number(opts.port) || 993 } : detectProvider(address);
  if (!prov.host) return { ok: false, error: "无法从邮箱域名识别 IMAP 服务器，请展开「高级」填 host" };
  const s = { address, host: prov.host, port: prov.port || 993, secure: true };
  const client = makeImapClient(s, password);
  try {
    await client.connect();
    const boxes = await client.list();
    try { await client.logout(); } catch {}
    return { ok: true, provider: prov.key, host: prov.host, port: s.port, mailboxes: boxes.map((b) => String(b.path)).slice(0, 50) };
  } catch (e) {
    try { client.close(); } catch {}
    return { ok: false, error: normalizeImapError(e) };
  }
}

/** 添加/更新一个邮箱账号并启用。opts.id 用于重新启用已有账号（不必再填授权码）。 */
export async function enableEmail(dir, opts = {}) {
  const settings = loadEmailSettings(dir);
  let old = null;
  if (opts.id) old = settings.accounts.find((a) => a.id === opts.id) || null;
  const address = String(opts.address || (old && old.address) || "").trim().toLowerCase();
  const password = String(opts.password || "") || getEmailSecret(dir, address) || "";
  if (!password) return { ok: false, error: "请填授权码" };
  const t = await testEmailConnection(dir, {
    address, password,
    host: opts.host || (old && old.host) || undefined,
    port: opts.port || (old && old.port) || undefined,
  });
  if (!t.ok) return t;
  setEmailSecret(dir, address, password);
  if (!old) old = settings.accounts.find((a) => a.address === address) || null;
  const acc = normalizeAccount({
    ...(old || {}),
    id: old ? old.id : accountIdFor(address),
    enabled: true, address, provider: t.provider, host: t.host, port: t.port,
    folders: Array.isArray(opts.folders) && opts.folders.length ? opts.folders : (old && old.folders) || ["INBOX"],
    windowMonths: opts.windowMonths === undefined ? (old ? old.windowMonths : null) : opts.windowMonths,
    allowedSenders: Array.isArray(opts.allowedSenders) && opts.allowedSenders.length ? opts.allowedSenders : old ? old.allowedSenders : DEFAULT_BANK_DOMAINS.slice(),
    allowedSendersCustomized: opts.allowedSendersCustomized !== undefined ? !!opts.allowedSendersCustomized : (old ? old.allowedSendersCustomized : false),
    lastScanAt: old ? old.lastScanAt : null, lastCandidateCount: old ? old.lastCandidateCount : 0,
  });
  const accounts = settings.accounts.filter((a) => a.id !== acc.id && a.address !== acc.address);
  accounts.push(acc);
  saveEmailSettings(dir, { ...settings, accounts });
  return { ok: true, accountId: acc.id, status: emailStatus(dir), mailboxes: t.mailboxes };
}

export function disableEmail(dir, id) {
  const settings = loadEmailSettings(dir);
  const a = id ? settings.accounts.find((x) => x.id === id) : settings.accounts[0];
  if (!a) return { ok: false, error: "找不到这个邮箱" };
  a.enabled = false;
  saveEmailSettings(dir, settings);
  return { ok: true, status: emailStatus(dir) };
}

export function disconnectEmail(dir, id) {
  const settings = loadEmailSettings(dir);
  const i = settings.accounts.findIndex((x) => x.id === id);
  if (i < 0) return { ok: false, error: "找不到这个邮箱" };
  const a = settings.accounts[i];
  deleteEmailSecret(dir, a.address);
  settings.accounts.splice(i, 1);
  saveEmailSettings(dir, settings);
  return { ok: true, status: emailStatus(dir) };
}

export function saveEmailOptions(dir, patch = {}) {
  const settings = loadEmailSettings(dir);
  const a = patch.id ? settings.accounts.find((x) => x.id === patch.id) : settings.accounts[0];
  if (!a) return { ok: false, error: "找不到这个邮箱" };
  if (Array.isArray(patch.folders)) a.folders = patch.folders.map(String).filter(Boolean).slice(0, 10);
  if (patch.windowMonths !== undefined) a.windowMonths = patch.windowMonths === null || Number(patch.windowMonths) === 0 ? null : Number(patch.windowMonths);
  if (Array.isArray(patch.allowedSenders)) { a.allowedSenders = patch.allowedSenders.map((x) => String(x).trim().toLowerCase()).filter(Boolean); a.allowedSendersCustomized = true; }
  if (patch.host !== undefined && String(patch.host).trim()) a.host = String(patch.host).trim();
  if (patch.port !== undefined && Number(patch.port)) a.port = Number(patch.port);
  if (patch.label !== undefined) a.label = String(patch.label);
  if (patch.autoCheck !== undefined) settings.autoCheck = !!patch.autoCheck;
  saveEmailSettings(dir, settings);
  return { ok: true, status: emailStatus(dir) };
}

// ---------- pure helpers (unit-testable) ----------

export function senderAllowed(fromAddress, allowed) {
  const a = String(fromAddress || "").toLowerCase();
  const at = a.lastIndexOf("@");
  if (at < 0) return false;
  const dom = a.slice(at + 1);
  return (allowed || []).some((x) => {
    const d = String(x).toLowerCase().trim().replace(/^@/, "");
    return !!d && (dom === d || dom.endsWith("." + d));
  });
}

export function subjectLooksLikeStatement(subject) {
  return /(账单|对账单|电子账单|月结单|消费明细|statement)/i.test(String(subject || ""));
}

export function normalizeMessageId(mid) {
  return String(mid || "").trim().replace(/^<|>$/g, "");
}

export function collectAttachments(node) {
  const out = [];
  const walk = (n) => {
    if (!n) return;
    if (n.filename || n.disposition === "attachment") {
      out.push({ filename: n.filename || "attachment", contentType: (String(n.type || "") + "/" + String(n.subtype || "")).toLowerCase(), size: Number(n.size) || 0 });
    }
    if (Array.isArray(n.childNodes)) for (const c of n.childNodes) walk(c);
  };
  walk(node);
  return out;
}

export function candidateFromMessage(msg, folder, allowedSenders) {
  const env = msg.envelope || {};
  const addrs = (env.from || []).map((x) => x.address).filter(Boolean);
  if (!addrs.some((a) => senderAllowed(a, allowedSenders))) return null;
  const subject = env.subject || "";
  if (!subjectLooksLikeStatement(subject)) return null;
  const fromText = (env.from || []).map((x) => (x.name ? x.name + " <" + x.address + ">" : x.address)).join(", ");
  const messageId = normalizeMessageId(env.messageId || ("uid:" + folder + ":" + msg.uid));
  const dt = env.date ? new Date(env.date) : (msg.internalDate ? new Date(msg.internalDate) : null);
  return {
    folder: folder, uid: Number(msg.uid), messageId: messageId, from: fromText, fromAddress: addrs[0],
    subject: subject, date: dt ? dt.toISOString() : null, size: Number(msg.size) || 0,
    attachments: collectAttachments(msg.bodyStructure), whitelisted: true,
  };
}

/** 标题像账单、但发件人不在白名单 → 只作为「疑似」候选（whitelisted:false），用户可勾选确认 */
export function unlistedCandidateFromMessage(msg, folder) {
  const env = msg.envelope || {};
  const subject = env.subject || "";
  if (!subjectLooksLikeStatement(subject)) return null;
  const addrs = (env.from || []).map((x) => x.address).filter(Boolean);
  const fromText = (env.from || []).map((x) => (x.name ? x.name + " <" + x.address + ">" : x.address)).join(", ");
  const messageId = normalizeMessageId(env.messageId || ("uid:" + folder + ":" + msg.uid));
  const dt = env.date ? new Date(env.date) : (msg.internalDate ? new Date(msg.internalDate) : null);
  return {
    folder: folder, uid: Number(msg.uid), messageId: messageId, from: fromText, fromAddress: addrs[0] || "",
    subject: subject, date: dt ? dt.toISOString() : null, size: Number(msg.size) || 0,
    attachments: collectAttachments(msg.bodyStructure), whitelisted: false,
  };
}

export function withinWindow(dateIso, windowMonths) {
  if (windowMonths === null || windowMonths === undefined || windowMonths === 0) return true;
  const d = Date.parse(dateIso);
  if (!Number.isFinite(d)) return true;
  return Date.now() - d <= Number(windowMonths) * 30.44 * 24 * 3600 * 1000;
}

export async function scanWithClient(client, settings) {
  const folders = settings.folders && settings.folders.length ? settings.folders : ["INBOX"];
  const out = []; const warnings = []; let scanned = 0;
  for (const folder of folders) {
    try { await client.mailboxOpen(folder, { readOnly: true }); }
    catch (e) { warnings.push("打开文件夹失败：" + folder + "（" + String(e.message || e) + "）"); continue; }
    const exists = client.mailbox ? Number(client.mailbox.exists) : 0;
    if (!exists) continue;
    const unlisted = [];
    for await (const msg of client.fetch("1:*", { uid: true, envelope: true, bodyStructure: true, size: true, internalDate: true })) {
      scanned++;
      const c = candidateFromMessage(msg, folder, settings.allowedSenders || DEFAULT_BANK_DOMAINS);
      if (c) { if (withinWindow(c.date, settings.windowMonths)) out.push(c); continue; }
      if (subjectLooksLikeStatement((msg.envelope || {}).subject || "")) {
        const u = unlistedCandidateFromMessage(msg, folder);
        if (u && withinWindow(u.date, settings.windowMonths)) unlisted.push(u);
      }
    }
    for (const u of unlisted) out.push(u);
  }
  out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const wcount = out.filter((c) => c.whitelisted !== false).length;
  return { candidates: out.slice(0, 300), candidateCount: out.length, whitelistedCount: wcount, unlistedCount: out.length - wcount, scanned: scanned, warnings: warnings };
}

export async function scanEmail(dir, opts = {}) {
  const settings = loadEmailSettings(dir);
  if (!settings.accounts.length) return { ok: false, error: "邮箱账单识别未启用（📒 个人记账 → ⚙ 设置 → 邮箱账单识别）" };
  const targets = opts.accountId ? settings.accounts.filter((x) => x.id === opts.accountId) : settings.accounts.filter((x) => x.enabled);
  if (!targets.length) return { ok: false, error: "没有已启用的邮箱（在 ⚙ 设置里启用）" };
  const all = []; const per = []; let totalScanned = 0; let okCount = 0;
  for (const acc of targets) {
    const password = getEmailSecret(dir, acc.address);
    if (!password) { per.push({ id: acc.id, address: acc.address, ok: false, error: "授权码不存在，请重新填写" }); continue; }
    const client = makeImapClient(acc, password);
    try {
      await client.connect();
      const res = await scanWithClient(client, acc);
      okCount++;
      acc.lastScanAt = nowIso(); acc.lastCandidateCount = res.candidateCount;
      all.push(...res.candidates.map((c) => ({ ...c, accountId: acc.id, accountAddress: acc.address })));
      totalScanned += res.scanned;
      per.push({ id: acc.id, address: acc.address, ok: true, scanned: res.scanned, candidateCount: res.candidateCount, warnings: res.warnings });
    } catch (e) {
      per.push({ id: acc.id, address: acc.address, ok: false, error: normalizeImapError(e) });
    } finally { try { await client.logout(); } catch {} }
  }
  saveEmailSettings(dir, settings);
  if (!okCount) return { ok: false, error: (per[0] && per[0].error) || "扫描失败", accounts: per };
  all.sort((x, y) => String(y.date).localeCompare(String(x.date)));
  const st = loadScanState(dir);
  st.lastScanAt = nowIso(); st.lastCandidateCount = all.length; saveScanState(dir, st);
  const imported = new Set(st.importedMessageIds || []);
  const cands = all.slice(0, 300).map((c) => ({ ...c, imported: imported.has(c.messageId) }));
  const wcount = all.filter((c) => c.whitelisted !== false).length;
  return { ok: true, candidates: cands, candidateCount: all.length, whitelistedCount: wcount, unlistedCount: all.length - wcount, scanned: totalScanned, accounts: per, warnings: [], at: st.lastScanAt };
}

// ---------- statement parsing ----------

export function normalizeStatementText(text) {
  let t = String(text || "");
  t = t.replace(/\u00a0/g, " ").replace(/\u3000/g, " ");
  t = t.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
  t = t.replace(/／/g, "/").replace(/．/g, ".").replace(/[−–—]/g, "-");
  t = t.replace(/\r\n?/g, "\n");
  return t;
}

const DATE_YMD = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/;
const DATE_MD = /(?<!\d)(\d{1,2})\s*[-/]\s*(\d{1,2})(?!\d)/;
const SUMMARY_RE = /本期应还|最低还款|到期还款日?|账单日|还款日|本期账单|信用额度|可用额度|积分|账单周期|账单月份|账单区间/;

function pad2(n) { return String(n).padStart(2, "0"); }

export function parseStatementLines(text, opts = {}) {
  const norm = normalizeStatementText(text);
  const lines = norm.split("\n");
  const rows = []; const warnings = [];
  const defaultYear = opts.year || new Date().getFullYear();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    let y = null, mn = null, d = null, dateEnd = 0;
    let m = DATE_YMD.exec(line);
    if (m) { y = Number(m[1]); mn = Number(m[2]); d = Number(m[3]); dateEnd = m.index + m[0].length; }
    else {
      const m2 = DATE_MD.exec(line);
      if (!m2) continue;
      mn = Number(m2[1]); d = Number(m2[2]); y = defaultYear; dateEnd = m2.index + m2[0].length;
      if (mn < 1 || mn > 12 || d < 1 || d > 31) continue;
    }
    if (SUMMARY_RE.test(line)) continue;
    // amounts: last money-looking number on the line
    const re = /-?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{1,2}/g;
    let mm; let last = null;
    while ((mm = re.exec(line))) last = { raw: mm[0], idx: mm.index };
    if (!last) continue;
    let desc = line.slice(dateEnd, last.idx).trim();
    desc = desc.replace(new RegExp(DATE_YMD.source, "g"), " ").replace(new RegExp(DATE_MD.source, "g"), " ");
    desc = desc.replace(/^[-|:：\s]+/, "").replace(/[-|:\s]+$/, "").replace(/\s+/g, " ").trim();
    if (!desc) desc = "未识别商户";
    let txn = "expense";
    if (last.raw.startsWith("-") || /退款|冲正|退货/.test(line)) txn = "refund";
    let cents;
    try { cents = Math.abs(core.toCents(last.raw.replace(/,/g, ""))); } catch { continue; }
    rows.push({
      occurred_at: y + "-" + pad2(mn) + "-" + pad2(d), merchant: desc.slice(0, 60),
      amount_cents: cents, txn_type: txn, raw: line.slice(0, 200),
    });
  }
  if (!rows.length) warnings.push("没有自动识别出交易行（可能版式较特殊）");
  return { rows: rows, warnings: warnings };
}

export function findStatementTotal(text) {
  const t = normalizeStatementText(text);
  const pats = [
    /本期应还(?:款)?(?:金额|总额|额)?\s*[:：]?\s*[¥￥]?\s*([\d,]+\.\d{2})/,
    /本期账单(?:金额|应还)?\s*[:：]?\s*[¥￥]?\s*([\d,]+\.\d{2})/,
    /本期消费合计\s*[:：]?\s*[¥￥]?\s*([\d,]+\.\d{2})/,
    /消费合计\s*[:：]?\s*[¥￥]?\s*([\d,]+\.\d{2})/,
  ];
  for (const p of pats) {
    const m = p.exec(t);
    if (m) { try { return Math.abs(core.toCents(m[1].replace(/,/g, ""))); } catch {} }
  }
  return null;
}


/** 账单「总账摘要」：只含汇总金额、到期日、账单周期、卡尾号（很多银行电子账单只有摘要，没有逐笔明细） */
export function parseStatementSummary(text) {
  const t = normalizeStatementText(text);
  const out = {};
  let m = /(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日\s*(?:至|到|—|-|~)\s*(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/.exec(t);
  if (!m) m = /(\d{4})-(\d{1,2})-(\d{1,2})\s*(?:至|到|~|—)\s*(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) out.period_start = m[1] + "-" + pad2(Number(m[2])) + "-" + pad2(Number(m[3])), out.period_end = m[4] + "-" + pad2(Number(m[5])) + "-" + pad2(Number(m[6]));
  m = /到期还款日\s*[：:]?\s*(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/.exec(t) || /到期还款日\s*[：:]?\s*(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) out.due_date = m[1] + "-" + pad2(Number(m[2])) + "-" + pad2(Number(m[3]));
  m = /本期应还款总额[\s\S]{0,400}?(?:CNY|RMB|[¥￥])?\s*([\d,]+\.\d{2})/.exec(t);
  if (m) { try { out.total_due_cents = Math.abs(core.toCents(m[1].replace(/,/g, ""))); } catch {} }
  m = /本期最低还款额[\s\S]{0,400}?(?:CNY|RMB|[¥￥])?\s*([\d,]+\.\d{2})/.exec(t);
  if (m) { try { out.min_payment_cents = Math.abs(core.toCents(m[1].replace(/,/g, ""))); } catch {} }
  m = /(\d{4})[- ]\d{2}\*\*[- ]?\*{4}[- ]?(\d{4})/.exec(t);
  if (m) { out.card_last4 = m[2]; }
  m = /(\d{4})年\s*(\d{1,2})月\s*账单/.exec(t);
  if (m) out.statement_month = m[1] + "-" + pad2(Number(m[2]));
  return Object.keys(out).length ? out : null;
}

export function parseStatementCsvText(text) {
  const table = core.parseCsvText(normalizeStatementText(text));
  if (!table.length) return { rows: [], warnings: ["CSV 为空"] };
  const header = table[0].map((s) => s.trim());
  const find = (cands) => header.findIndex((h) => cands.some((c) => h.includes(c)));
  const iDate = find(["交易日期", "交易时间", "记账日期", "交易日", "日期"]);
  const iAmt = find(["交易金额", "金额", "人民币金额", "支出金额"]);
  const iMer = find(["交易摘要", "交易对方", "商户名称", "摘要", "对方户名", "商户"]);
  const iType = find(["收/支", "收支"]);
  if (iDate < 0 || iAmt < 0) return { rows: [], warnings: ["CSV 未找到日期/金额列"] };
  const rows = [];
  for (let i = 1; i < table.length; i++) {
    const r = table[i]; if (!r.length) continue;
    const ds = String(r[iDate] || "").trim();
    const m = DATE_YMD.exec(ds) || DATE_MD.exec(ds);
    if (!m) continue;
    let y, mn, d;
    if (m.length >= 4) { y = Number(m[1]); mn = Number(m[2]); d = Number(m[3]); }
    else { mn = Number(m[1]); d = Number(m[2]); y = new Date().getFullYear(); }
    const amtStr = String(r[iAmt] || "").replace(/[¥￥,，\s]/g, "");
    let cents; try { cents = Math.abs(core.toCents(amtStr)); } catch { continue; }
    let txn = "expense";
    if (amtStr.startsWith("-") || (iType >= 0 && String(r[iType] || "").includes("收入"))) txn = "refund";
    if (iType >= 0 && String(r[iType] || "").includes("收入")) txn = "income";
    rows.push({
      occurred_at: y + "-" + pad2(mn) + "-" + pad2(d),
      merchant: iMer >= 0 ? String(r[iMer] || "").slice(0, 60) : "未识别商户",
      amount_cents: cents, txn_type: txn, raw: r.join(" | ").slice(0, 200),
    });
  }
  return { rows: rows, warnings: rows.length ? [] : ["CSV 没有可识别行"] };
}

export function htmlToText(html) {
  let s = String(html || "");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<(br|\/p|\/tr|\/div|\/li)[^>]*>/gi, "\n");
  s = s.replace(/<\/(td|th)>/gi, " ");
  s = s.replace(/<[^>]+>/g, " ");
  s = s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  s = s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  return s;
}

export async function pdfToText(buffer, password) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), password: password || undefined, useSystemFonts: true, verbosity: 0 });
  const doc = await task.promise;
  const pages = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const items = tc.items.filter((it) => typeof it.str === "string" && it.str !== "");
      const arr = items.map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5] }));
      arr.sort((a, b) => (b.y - a.y) || (a.x - b.x));
      const lines = []; let cur = []; let cy = null;
      for (const it of arr) {
        if (cy === null || Math.abs(it.y - cy) <= 3) { cur.push(it.str); if (cy === null) cy = it.y; }
        else { lines.push(cur.join(" ")); cur = [it.str]; cy = it.y; }
      }
      if (cur.length) lines.push(cur.join(" "));
      pages.push(lines.join("\n"));
    }
  } finally { try { await doc.destroy(); } catch {} }
  return pages.join("\n");
}

export async function parseStatementBuffer({ filename, contentType, buffer, password }) {
  const name = String(filename || "").toLowerCase();
  const ct = String(contentType || "").toLowerCase();
  let text = ""; let kind = "text"; let csvRows = null;
  try {
    if (name.endsWith(".pdf") || ct.includes("pdf")) {
      kind = "pdf";
      text = await pdfToText(buffer, password);
    } else if (name.endsWith(".csv") || ct.includes("csv")) {
      kind = "csv"; text = buffer.toString("utf8");
    } else if (name.endsWith(".html") || name.endsWith(".htm") || ct.includes("html")) {
      kind = "html"; text = htmlToText(buffer.toString("utf8"));
    } else if (name.endsWith(".txt") || ct.startsWith("text/")) {
      kind = "text"; text = buffer.toString("utf8");
    } else {
      return { ok: false, error: "unsupported", message: "暂不支持这种附件类型：" + (filename || ct) };
    }
  } catch (e) {
    const nm = String(e && e.name || "");
    if (/Password/i.test(nm) || /password/i.test(String(e.message || ""))) {
      return { ok: false, error: "password_required", message: "这个 PDF 有口令，需要口令才能解析" };
    }
    return { ok: false, error: "parse_failed", message: "解析失败：" + String(e.message || e) };
  }
  let parsed;
  if (kind === "csv") { const c = parseStatementCsvText(text); parsed = c; }
  else parsed = parseStatementLines(text);
  const total = findStatementTotal(text);
  const sum = parsed.rows.reduce((s, r) => s + (r.txn_type === "refund" ? -r.amount_cents : r.amount_cents), 0);
  const reconcile = total === null ? "unknown" : (Math.abs(total - sum) < 1 ? "matched" : "mismatch");
  const summary = parseStatementSummary(text);
  return { ok: true, kind, rows: parsed.rows, warnings: parsed.warnings || [], statementTotalCents: total, sumCents: sum, reconcile, textLength: text.length, summary };
}

export function emailRowKey(messageId, row, index) {
  const h = crypto.createHash("sha256")
    .update([row.occurred_at, row.amount_cents, row.merchant || "", row.txn_no || "", String(index)].join("|"))
    .digest("hex").slice(0, 16);
  return "email:" + messageId + ":" + h;
}

export async function previewEmail(dir, param = {}) {
  const settings = loadEmailSettings(dir);
  let acc = param.accountId ? settings.accounts.find((a) => a.id === param.accountId) : null;
  if (!acc) acc = settings.accounts.find((a) => a.enabled) || null;
  if (!acc) return { ok: false, error: "邮箱账单识别未启用" };
  if (!acc.enabled) return { ok: false, error: "这个邮箱已停用" };
  const pw = getEmailSecret(dir, acc.address);
  if (!pw) return { ok: false, error: "授权码不存在，请重新填写" };
  const folder = param.folder || acc.folders[0] || "INBOX";
  const uid = Number(param.uid);
  if (!uid) return { ok: false, error: "缺少 uid" };
  const client = makeImapClient(acc, pw);
  try { await client.connect(); } catch (e) { try { client.close(); } catch {} return { ok: false, error: normalizeImapError(e) }; }
  try {
    await client.mailboxOpen(folder, { readOnly: true });
    const msg = await client.fetchOne(uid, { source: true, envelope: true }, { uid: true });
    if (!msg || !msg.source) return { ok: false, error: "邮件没找到（uid " + uid + "）" };
    const parsed = await simpleParser(msg.source);
    const messageId = normalizeMessageId(parsed.messageId || param.messageId || ("uid:" + folder + ":" + uid));
    const atts = (parsed.attachments || []).filter((a) => a.filename || a.contentType);
    const parts = [];
    for (const a of atts) {
      const buf = Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content || "");
      if (buf.length > 20 * 1024 * 1024) { parts.push({ filename: a.filename || "attachment", ok: false, error: "too_large", message: "附件超过 20MB，跳过" }); continue; }
      const p = await parseStatementBuffer({ filename: a.filename || "attachment", contentType: a.contentType || "", buffer: buf, password: param.password });
      parts.push({ filename: a.filename || "attachment", contentType: a.contentType || "", size: buf.length, ...p });
    }
    if (!atts.length) {
      const text = parsed.text || (parsed.html ? htmlToText(String(parsed.html)) : "");
      if (text) {
        const p = await parseStatementBuffer({ filename: "email-body.txt", contentType: "text/plain", buffer: Buffer.from(text) });
        parts.push({ filename: "(邮件正文)", contentType: "text/plain", size: text.length, ...p });
      }
    }
    const allRows = [];
    let idx = 0;
    for (const part of parts) {
      if (!part.ok) continue;
      for (const r of part.rows || []) {
        const i = idx++;
        allRows.push({ ...r, index: i, rowKey: emailRowKey(messageId, r, i), filename: part.filename });
      }
    }
    const summary = parts.map((p) => p.summary).find(Boolean) || null;
    return {
      ok: true, accountId: acc.id, accountAddress: acc.address, messageId, folder, uid, subject: String(parsed.subject || ""), from: String(parsed.from && parsed.from.text || ""),
      date: parsed.date ? new Date(parsed.date).toISOString() : null, attachments: parts, rows: allRows, warnings: [], summary,
    };
  } catch (e) {
    return { ok: false, error: "读取/解析失败：" + String(e.message || e) };
  } finally { try { await client.logout(); } catch {} }
}

export async function importEmailRows(dir, payload = {}) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  const out = { ok: true, added: 0, duplicate: 0, softDuplicate: 0, errors: [], results: [] };
  const st = loadScanState(dir);
  const importedSet = new Set(st.importedMessageIds || []);
  for (const it of items) {
    const messageId = normalizeMessageId(it.messageId);
    for (const row of it.rows || []) {
      const key = row.idempotency_key || emailRowKey(messageId, row, row.index);
      const args = {
        amount_cents: Number(row.amount_cents), txn_type: row.txn_type || "expense",
        occurred_at: row.occurred_at, merchant: row.merchant || "", account: row.account || "",
        source: "email", source_ref: "email:" + messageId, txn_no: row.txn_no || "",
        idempotency_key: key, memo: row.memo || "",
      };
      if (row.category) args.category = row.category;
      if (row.subcategory) args.subcategory = row.subcategory;
      try {
        const r = core.addTransaction(dir, args);
        if (r.added) out.added++;
        else if (r.duplicate) out.duplicate++;
        else if (r.softDuplicate) out.softDuplicate++;
        out.results.push({ index: row.index, ok: true, added: !!r.added, duplicate: !!r.duplicate, softDuplicate: !!r.softDuplicate, id: r.id || (r.existing && r.existing.id) || null, candidates: r.candidates ? r.candidates.slice(0, 3).map((c) => ({ id: c.id, occurred_at: c.occurred_at, merchant: c.merchant, amount_cents: c.amount_cents })) : undefined });
      } catch (e) { out.errors.push({ index: row.index, error: String(e.message || e) }); out.results.push({ index: row.index, ok: false, error: String(e.message || e) }); }
    }
    if (messageId) importedSet.add(messageId);
  }
  st.importedMessageIds = Array.from(importedSet).slice(-2000);
  saveScanState(dir, st);
  try {
    fs.mkdirSync(importsDir(dir), { recursive: true });
    fs.writeFileSync(path.join(importsDir(dir), String(Date.now()) + ".json"), JSON.stringify({ at: nowIso(), payload: { items: items.map((i2) => ({ messageId: i2.messageId, rows: i2.rows })) }, out }, null, 2));
  } catch {}
  return out;
}
