// dsh-plugin-ledger — browser client: sidebar 「📒 个人记账」 entry + ledger overlay panel.
window.__ModuleLoader__.load({
  id: 'dsh-plugin-ledger',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const exports = {};

    let open = false;
    const listeners = new Set();
    const setOpen = (v) => { open = v; for (const l of listeners) l(); };
    const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };

    const CSS = {
      overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.42)', zIndex: 9000, display: 'flex', justifyContent: 'flex-end' },
      panel: { width: 'min(640px, 96vw)', height: '100%', background: 'var(--color-bg, #14161c)', color: 'var(--color-text, #f2f2f4)',
        borderLeft: '1px solid var(--color-border, rgba(127,127,127,.25))', display: 'flex', flexDirection: 'column',
        boxShadow: '-8px 0 28px rgba(0,0,0,.35)' },
      header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderBottom: '1px solid var(--color-border, rgba(127,127,127,.22))' },
      body: { flex: 1, overflow: 'auto', padding: '12px 16px' },
      card: { border: '1px solid var(--color-border, rgba(127,127,127,.22))', borderRadius: 10, padding: '10px 12px', marginBottom: 10, background: 'var(--color-bg-elevated, rgba(127,127,127,.07))' },
      row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
      input: { flex: 1, minWidth: 90, padding: '7px 9px', borderRadius: 8, border: '1px solid var(--color-border, rgba(127,127,127,.3))', background: 'var(--color-bg, #14161c)', color: 'inherit', font: 'inherit', boxSizing: 'border-box' },
      btn: { padding: '7px 11px', borderRadius: 8, border: '1px solid var(--color-border, rgba(127,127,127,.3))', background: 'var(--color-bg-elevated, rgba(127,127,127,.12))', color: 'inherit', cursor: 'pointer', font: 'inherit' },
      btnPrimary: { padding: '7px 12px', borderRadius: 8, border: '1px solid var(--color-primary, #4f7cff)', background: 'var(--color-primary, #4f7cff)', color: '#fff', cursor: 'pointer', font: 'inherit' },
      muted: { color: 'var(--color-text-muted, #9297a2)', fontSize: 12 },
      big: { fontSize: 22, fontWeight: 650 },
      bar: { height: 8, borderRadius: 4, background: 'var(--color-primary, #4f7cff)', opacity: .65 },
      td: { padding: '4px 4px', verticalAlign: 'top' },
    };

    function pad2(n) { return String(n).padStart(2, '0'); }
    function localDate() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
    function localMonth() { return localDate().slice(0, 7); }
    function shiftMonth(ym, delta) { const p = ym.split('-').map(Number); const t = p[0] * 12 + (p[1] - 1) + delta; return Math.floor(t / 12) + '-' + pad2((t % 12) + 1); }
    function money(cents) { return '¥' + (Number(cents) / 100).toFixed(2); }

    async function api(p, init) {
      const res = await fetch('/api/ledger' + p, Object.assign({ headers: { 'content-type': 'application/json' } }, init || {}));
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      return j;
    }

    function Summary({ s }) {
      if (!s) return null;
      return h('div', { style: CSS.card },
        h('div', { style: CSS.row },
          h('div', { style: { flex: 1 } }, h('div', { style: CSS.muted }, '本月净支出'), h('div', { style: CSS.big }, money(s.net_expense_cents))),
          h('div', { style: { flex: 1 } }, h('div', { style: CSS.muted }, '收入'), h('div', { style: CSS.big }, money(s.income_cents))),
          h('div', { style: { flex: 1 } }, h('div', { style: CSS.muted }, '笔数'), h('div', { style: CSS.big }, String(s.count)))),
        h('div', { style: Object.assign({}, CSS.muted, { marginTop: 6 }) },
          '毛支出 ' + money(s.expense_cents) + ' ｜ 退款 ' + money(s.refund_cents)
          + (s.change_pct !== null && s.change_pct !== undefined ? ' ｜ 较上月 ' + (s.change_pct >= 0 ? '+' : '') + s.change_pct + '%' : '')),
        s.by_category && s.by_category.length ? h('div', { style: { marginTop: 8 } },
          s.by_category.slice(0, 8).map((c) => h('div', { key: c.category, style: Object.assign({}, CSS.row, { marginTop: 4 }) },
            h('span', { style: { width: 70, fontSize: 13 } }, c.category),
            h('div', { style: { flex: 1, background: 'rgba(127,127,127,.15)', borderRadius: 4 } },
              h('div', { style: Object.assign({}, CSS.bar, { width: Math.max(2, Math.round(c.amount_cents / Math.max(1, s.net_expense_cents) * 100)) + '%' }) })),
            h('span', { style: Object.assign({}, CSS.muted, { width: 80, textAlign: 'right' }) }, money(c.amount_cents))))) : null,
        s.largest ? h('div', { style: Object.assign({}, CSS.muted, { marginTop: 6 }) },
          '最大一笔：' + String(s.largest.occurred_at).slice(0, 10) + ' · ' + s.largest.merchant + ' · ' + money(s.largest.amount_cents)) : null);
    }

    function AddForm({ categories, onAdded }) {
      const [amount, setAmount] = React.useState('');
      const [merchant, setMerchant] = React.useState('');
      const [category, setCategory] = React.useState('');
      const [account, setAccount] = React.useState('');
      const [date, setDate] = React.useState(localDate());
      const [type, setType] = React.useState('expense');
      const [msg, setMsg] = React.useState('');
      const [busy, setBusy] = React.useState(false);

      async function submit(force) {
        if (!amount.trim()) { setMsg('请填金额'); return; }
        setBusy(true); setMsg('');
        try {
          const body = { amount: amount.trim(), merchant: merchant.trim(), account: account.trim(), category: category || undefined, occurred_at: date || undefined, txn_type: type, source: 'manual', force: !!force };
          const r = await api('/add', { method: 'POST', body: JSON.stringify(body) });
          if (r.added) { setAmount(''); setMerchant(''); setMsg('已记 ✅'); onAdded && onAdded(); }
          else if (r.softDuplicate) {
            const c = (r.candidates || [])[0];
            if (window.confirm('疑似重复：' + (c ? (c.occurred_at.slice(0, 10) + ' ' + c.merchant + ' ' + money(c.amount_cents)) : '') + '\n\n仍然要记这一笔吗？')) return submit(true);
            setMsg('已取消（疑似重复）');
          } else if (r.duplicate) setMsg('已存在相同幂等键的记录');
          else setMsg(r.error || '未写入');
        } catch (e) { setMsg(String(e.message || e)); } finally { setBusy(false); }
      }

      return h('div', { style: CSS.card },
        h('div', { style: Object.assign({}, CSS.row) },
          h('div', { style: { fontWeight: 600, width: '100%', marginBottom: 2 } }, '快速记一笔'),
          h('input', { style: CSS.input, placeholder: '金额（元）', value: amount, onChange: (e) => setAmount(e.target.value) }),
          h('input', { style: CSS.input, placeholder: '商户', value: merchant, onChange: (e) => setMerchant(e.target.value) }),
          h('select', { style: CSS.input, value: category, onChange: (e) => setCategory(e.target.value) },
            h('option', { value: '' }, '分类：自动'), (categories || []).map((c) => h('option', { key: c, value: c }, c)))),
        h('div', { style: Object.assign({}, CSS.row, { marginTop: 6 }) },
          h('select', { style: CSS.input, value: type, onChange: (e) => setType(e.target.value) },
            [['expense', '支出'], ['income', '收入'], ['transfer', '转账'], ['refund', '退款']].map((x) => h('option', { key: x[0], value: x[0] }, x[1]))),
          h('input', { style: CSS.input, placeholder: '账户（如 微信）', value: account, onChange: (e) => setAccount(e.target.value) }),
          h('input', { style: CSS.input, type: 'date', value: date, onChange: (e) => setDate(e.target.value) }),
          h('button', { style: CSS.btnPrimary, disabled: busy, onClick: () => submit(false) }, busy ? '…' : '记一笔')),
        msg ? h('div', { style: Object.assign({}, CSS.muted, { marginTop: 4 }) }, msg) : null);
    }

    function fmtTime(iso) { return String(iso || '').slice(0, 16).replace('T', ' '); }

    function authHelpFor(address) {
      const dom = String(address || '').toLowerCase().split('@')[1] || '';
      if (dom === 'qq.com' || dom === 'foxmail.com') return [
        'QQ 邮箱：网页版 → 设置 → 账号 → POP3/IMAP/SMTP/Exchange/CardDAV/CalDAV 服务 → 开启「IMAP/SMTP 服务」→ 按提示安全验证 → 页面显示 16 位授权码 → 复制。',
        '授权码不是 QQ 登录密码；关掉 IMAP 服务会立即失效。'];
      if (dom === '163.com' || dom === '126.com') return [
        '网易邮箱：网页版 → 设置 → POP3/SMTP/IMAP → 开启「IMAP/SMTP 服务」→ 设置「客户端授权密码」→ 短信验证 → 得到授权码。',
        '授权码不是邮箱登录密码。'];
      if (dom === 'gmail.com' || dom === 'googlemail.com') return [
        'Gmail：Google 账号 → 安全性 → 开启「两步验证」→「应用专用密码」→ 生成 16 位密码，填它。'];
      return [
        '其他邮箱：在邮箱网页版设置里找「IMAP / POP3/SMTP / 客户端授权码 / 应用专用密码」入口，开启 IMAP 并生成授权码。',
        'QQ 邮箱：设置 → 账号 → 开启「IMAP/SMTP 服务」→ 复制 16 位授权码。',
        '163 邮箱：设置 → POP3/SMTP/IMAP → 开启 IMAP → 设「客户端授权密码」。',
        '⚠️ 授权码不是邮箱登录密码；只显示一次，关掉 IMAP 服务会立即失效。'];
    }

    function EmailSettingsPanel(props) {
      const [st, setSt] = React.useState(null);
      const [defaults, setDefaults] = React.useState([]);
      const [err, setErr] = React.useState('');
      const [msg, setMsg] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [mode, setMode] = React.useState('list');
      const [showHelp, setShowHelp] = React.useState(false);
      const [adv, setAdv] = React.useState(false);
      const [form, setForm] = React.useState({ id: '', address: '', password: '', folders: 'INBOX', winMonths: '', senders: '', host: '', port: '993' });
      const [confirm, setConfirm] = React.useState(null);
      const [cands, setCands] = React.useState(null);
      const [picked, setPicked] = React.useState({});
      const [preview, setPreview] = React.useState(null);
      const [rowPicked, setRowPicked] = React.useState({});
      const [result, setResult] = React.useState(null);

      const load = React.useCallback(async () => {
        try {
          const j = await api('/email/settings');
          if (j.ok) { setSt(j.status); setDefaults(j.defaultDomains || []); }
          else setErr(j.error || '读取设置失败');
        } catch (e) { setErr(String(e.message || e)); }
      }, []);
      React.useEffect(() => { load(); }, [load]);

      function upd(k, v) { setForm(Object.assign({}, form, { [k]: v })); }
      function splitList(s) { return String(s || '').split(/[\s,，]+/).map((x) => x.trim()).filter(Boolean); }
      function advPatchFromForm() {
        const o = {
          folders: splitList(form.folders).length ? splitList(form.folders) : ['INBOX'],
          windowMonths: form.winMonths === '' ? null : Number(form.winMonths),
          allowedSenders: splitList(form.senders),
        };
        if (form.host && form.host.trim()) { o.host = form.host.trim(); o.port = Number(form.port) || 993; }
        if (form.id) o.id = form.id;
        return o;
      }
      function openForm() {
        setForm({ id: '', address: '', password: '', folders: 'INBOX', winMonths: '', senders: defaults.join(', '), host: '', port: '993' });
        setShowHelp(false); setAdv(false); setConfirm(null); setErr(''); setMsg(''); setMode('form');
      }
      function openAdv(a) {
        setForm({ id: a.id, address: a.address, password: '', folders: (a.folders || []).join(', '), winMonths: a.windowMonths == null ? '' : String(a.windowMonths), senders: (a.allowedSenders || []).join(', '), host: a.host || '', port: String(a.port || 993) });
        setAdv(true); setErr(''); setMsg(''); setMode('adv');
      }
      function backToList() { setMode('list'); setErr(''); setMsg(''); setConfirm(null); setPreview(null); setCands(null); }

      async function onTest() {
        setBusy(true); setErr(''); setMsg('');
        try {
          const body = Object.assign({ address: form.address.trim(), password: form.password }, advPatchFromForm());
          const r = await api('/email/test', { method: 'POST', body: JSON.stringify(body) });
          if (!r.ok) setErr(r.error || '连接失败'); else setConfirm(r);
        } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
      }
      async function onEnable() {
        setBusy(true); setErr('');
        try {
          const body = Object.assign({ address: form.address.trim(), password: form.password }, advPatchFromForm());
          const r = await api('/email/enable', { method: 'POST', body: JSON.stringify(body) });
          if (!r.ok) setErr(r.error || '启用失败');
          else { setSt(r.status); setConfirm(null); setMode('list'); setMsg('已添加并启用 ' + form.address.trim()); setForm(Object.assign({}, form, { password: '' })); }
        } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
      }
      async function onSaveAdv() {
        setBusy(true); setErr('');
        try {
          const r = await api('/email/options', { method: 'POST', body: JSON.stringify(advPatchFromForm()) });
          if (r.ok) { setSt(r.status); setMsg('已保存 ' + form.address); setMode('list'); } else setErr(r.error || '保存失败');
        } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
      }
      async function onDisable(a) { try { const r = await api('/email/disable', { method: 'POST', body: JSON.stringify({ id: a.id }) }); if (r.ok) setSt(r.status); else setErr(r.error || '停用失败'); } catch (e) { setErr(String(e.message || e)); } }
      async function onEnableExisting(a) {
        if (!a.hasSecret) { setErr('这个邮箱没有授权码，请断开后重新添加'); return; }
        setBusy(true); setErr('');
        try { const r = await api('/email/enable', { method: 'POST', body: JSON.stringify({ id: a.id }) }); if (r.ok) { setSt(r.status); setMsg('已重新启用 ' + a.address); } else setErr(r.error || '启用失败'); }
        catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
      }
      async function onDisconnect(a) {
        if (!window.confirm('断开并删除 ' + a.address + ' 的授权码？')) return;
        try {
          const r = await api('/email/disconnect', { method: 'POST', body: JSON.stringify({ id: a.id }) });
          if (r.ok) setSt(r.status); else setErr(r.error || '断开失败');
        } catch (e) { setErr(String(e.message || e)); }
      }
      async function onScan(accountId) {
        setBusy(true); setErr(''); setMsg('');
        try {
          const r = await api('/email/scan', { method: 'POST', body: JSON.stringify(accountId ? { accountId } : {}) });
          if (!r.ok) { setErr(r.error || '扫描失败'); return; }
          const cs = r.candidates || [];
          setCands(cs);
          const p = {}; for (const x of cs) p[(x.accountId || '') + '|' + x.folder + ':' + x.uid] = x.whitelisted !== false && !x.imported;
          setPicked(p); setPreview(null); setResult(null); setMode('candidates');
          if (!cs.length) setMsg('扫了 ' + r.scanned + ' 封，没找到疑似账单');
          const failed = (r.accounts || []).filter((a) => !a.ok);
          if (failed.length) setErr('部分邮箱扫描失败：' + failed.map((a) => a.address + ' ' + (a.error || '')).join('；'));
        } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
      }
      async function onPreview() {
        const items = (cands || []).filter((c) => picked[(c.accountId || '') + '|' + c.folder + ':' + c.uid]).map((c) => ({ accountId: c.accountId, folder: c.folder, uid: c.uid, messageId: c.messageId }));
        if (!items.length) { setErr('先勾选要解析的候选账单'); return; }
        setBusy(true); setErr('');
        try {
          const r = await api('/email/preview', { method: 'POST', body: JSON.stringify({ items }) });
          setPreview(r.items || []);
          const rp = {}; for (const it of (r.items || [])) if (it.ok) for (const row of (it.rows || [])) rp[it.messageId + ':' + row.index] = true;
          setRowPicked(rp); setMode('preview');
        } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
      }
      async function onImport() {
        const items = (preview || []).filter((p) => p.ok).map((p) => ({ messageId: p.messageId, rows: (p.rows || []).filter((r2) => rowPicked[p.messageId + ':' + r2.index]) }));
        if (!items.length) { setErr('没有勾选要导入的行'); return; }
        setBusy(true); setErr('');
        try { const r = await api('/email/import', { method: 'POST', body: JSON.stringify({ items }) }); setResult(r); setMode('done'); if (props.onImported) props.onImported(); }
        catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
      }

      const box = (title, content) => h('div', { style: CSS.card }, title ? h('div', { style: { fontWeight: 600, marginBottom: 4 } }, title) : null, content);
      const line = (txt) => h('div', { style: Object.assign({}, CSS.muted, { marginTop: 4 }) }, txt);
      const btn = (label, fn, opts) => h('button', Object.assign({ style: CSS.btn, disabled: busy, onClick: fn }, opts || {}), label);

      if (!st) return h('div', { style: CSS.muted }, '读取邮箱设置中…');

      if (mode === 'list') {
        const accounts = st.accounts || [];
        const enabledN = accounts.filter((a) => a.enabled).length;
        return h('div', null,
          h('div', { style: CSS.row },
            h('strong', { style: { fontSize: 15, flex: 1 } }, '邮箱账单识别（可选）'),
            h('span', { style: CSS.muted }, accounts.length ? ('已启用 ' + enabledN + ' / ' + accounts.length + ' 个邮箱') : '○ 未启用')),
          line('只读扫描银行发来的电子账单；不发信、不删信。'),
          err ? h('div', { style: { color: '#ff8a80', marginTop: 4 } }, err) : null,
          msg ? h('div', { style: { color: '#7dd87d', marginTop: 4 } }, msg) : null,
          accounts.map((a) => h('div', { key: a.id, style: CSS.card },
            h('div', { style: CSS.row },
              h('strong', { style: { flex: 1 } }, a.address),
              h('span', { style: CSS.muted }, a.enabled ? '● 已启用' : '○ 已停用')),
            line((a.host || '') + ':' + (a.port || 993) + ' · 文件夹 ' + (a.folders || ['INBOX']).join(', ') + ' · 时间窗 ' + (a.windowMonths == null ? '不限' : ('最近 ' + a.windowMonths + ' 个月')) + ' · 白名单 ' + (a.allowedSenders || []).length + ' 个域名'),
            a.lastScanAt ? line('上次检查：' + fmtTime(a.lastScanAt) + ' · 候选 ' + (a.lastCandidateCount || 0) + ' 封') : null,
            !a.hasSecret ? line('⚠ 没有授权码，需要重新填写') : null,
            h('div', { style: Object.assign({}, CSS.row, { marginTop: 6 }) },
              h('button', { style: CSS.btnPrimary, disabled: busy, onClick: () => onScan(a.id) }, '扫描此邮箱'),
              a.enabled ? btn('停用', () => onDisable(a)) : btn('重新启用', () => onEnableExisting(a)),
              btn('编辑高级', () => openAdv(a)),
              btn('断开并删除', () => onDisconnect(a))))),
          accounts.length === 0 ? h('div', { style: CSS.muted }, '还没有邮箱。点「＋ 添加邮箱」开始。') : null,
          h('div', { style: Object.assign({}, CSS.row, { marginTop: 8 }) },
            h('button', { style: CSS.btnPrimary, onClick: openForm }, '＋ 添加邮箱'),
            h('button', { style: CSS.btn, disabled: busy || !enabledN, onClick: () => onScan(null) }, busy ? '扫描中…' : '扫描全部邮箱')),
          line('只读：不发信、不删信；每批候选要你确认后才会导入。'));
      }

      if (mode === 'form' || mode === 'adv') {
        const isAdv = mode === 'adv';
        const help = authHelpFor(form.address);
        const fieldRow = (label, control) => h('div', null,
          h('div', { style: CSS.muted }, label), control);
        const inp = (k, ph, extra) => h('input', Object.assign({ style: Object.assign({}, CSS.input, { width: '100%' }), placeholder: ph, value: form[k], onChange: (e) => upd(k, e.target.value) }, extra || {}));
        return h('div', null,
          h('div', { style: CSS.row },
            h('strong', { style: { fontSize: 15, flex: 1 } }, isAdv ? ('编辑高级 · ' + form.address) : '添加邮箱'),
            h('button', { style: CSS.btn, onClick: backToList }, '返回')),
          err ? h('div', { style: { color: '#ff8a80', marginBottom: 4 } }, err) : null,
          !isAdv ? box('', h('div', null,
            fieldRow('邮箱地址', h('input', { style: Object.assign({}, CSS.input, { width: '100%' }), placeholder: 'me@qq.com', value: form.address, onChange: (e) => upd('address', e.target.value) })),
            h('div', { style: Object.assign({}, CSS.row, { marginTop: 6 }) },
              h('span', { style: CSS.muted }, '授权码'),
              h('button', { style: Object.assign({}, CSS.btn, { padding: '1px 6px', fontSize: 12 }), onClick: () => setShowHelp(!showHelp) }, '如何获取授权码？')),
            h('input', { style: Object.assign({}, CSS.input, { width: '100%' }), type: 'password', placeholder: 'IMAP 授权码 / 应用专用密码', value: form.password, onChange: (e) => upd('password', e.target.value) }),
            showHelp ? h('div', { style: Object.assign({}, CSS.card, { fontSize: 12, whiteSpace: 'pre-wrap' }) }, help.join('\n')) : null,
            h('div', { style: Object.assign({}, CSS.row, { marginTop: 8 }) },
              h('button', { style: CSS.btnPrimary, disabled: busy, onClick: onTest }, busy ? '连接中…' : '测试连接并启用')),
            line('授权码只存在这台电脑上，不进对话、不进日志。'),
            confirm ? h('div', { style: CSS.card },
              h('div', null, '连接成功 ✓'),
              h('div', { style: CSS.muted }, '将只读 ' + form.address + ' 的 ' + (form.folders || 'INBOX') + '（' + (form.winMonths === '' ? '不限时间，全部邮件' : '最近 ' + form.winMonths + ' 个月') + '）· 发件人限 ' + splitList(form.senders).length + ' 个域名。随时可断开。'),
              h('div', { style: CSS.muted }, '邮箱文件夹：' + (confirm.mailboxes || []).slice(0, 20).join(' · ')),
              h('div', { style: Object.assign({}, CSS.row, { marginTop: 6 }) },
                h('button', { style: CSS.btnPrimary, disabled: busy, onClick: onEnable }, '确认启用'),
                h('button', { style: CSS.btn, onClick: () => setConfirm(null) }, '取消'))) : null)) : null,
          isAdv ? box('', h('div', null,
            fieldRow('文件夹（逗号分隔）', inp('folders', 'INBOX')),
            fieldRow('时间窗（留空 = 不限；可填 3、6、12 个月）', inp('winMonths', '不限')),
            fieldRow('发件人白名单（域名，逗号分隔）', h('textarea', { style: Object.assign({}, CSS.input, { width: '100%', minHeight: 60 }), value: form.senders, onChange: (e) => upd('senders', e.target.value) })),
            fieldRow('IMAP 服务器 / 端口（留空则按邮箱域名自动识别）', h('div', { style: CSS.row },
              inp('host', 'imap.qq.com'),
              inp('port', '993', { onChange: (e) => upd('port', e.target.value.replace(/[^0-9]/g, '')) }))),
            h('div', { style: Object.assign({}, CSS.row, { marginTop: 8 }) },
              h('button', { style: CSS.btnPrimary, disabled: busy, onClick: onSaveAdv }, busy ? '保存中…' : '保存高级设置')))) : null,
          !isAdv ? h('div', { style: CSS.card },
            h('div', { style: Object.assign({}, CSS.row, { cursor: 'pointer' }), onClick: () => setAdv(!adv) },
              h('strong', null, '高级设置'), h('span', { style: CSS.muted }, adv ? '收起' : '展开')),
            adv ? h('div', null,
              fieldRow('文件夹（逗号分隔，默认 INBOX）', inp('folders', 'INBOX')),
              fieldRow('时间窗（留空 = 不限；可填 3、6、12 个月）', inp('winMonths', '不限')),
              fieldRow('发件人白名单（域名，逗号分隔）', h('textarea', { style: Object.assign({}, CSS.input, { width: '100%', minHeight: 60 }), value: form.senders, onChange: (e) => upd('senders', e.target.value) })),
              fieldRow('IMAP 服务器 / 端口（留空则自动识别）', h('div', { style: CSS.row },
                inp('host', 'imap.qq.com'),
                inp('port', '993', { onChange: (e) => upd('port', e.target.value.replace(/[^0-9]/g, '')) })))) : null) : null);
      }

      if (mode === 'candidates') {
        const cs = cands || [];
        const kOf = (c) => (c.accountId || '') + '|' + c.folder + ':' + c.uid;
        return h('div', null,
          h('div', { style: Object.assign({}, CSS.row, { marginBottom: 8 }) },
            h('strong', null, '疑似账单（' + cs.length + '）'), h('span', { style: CSS.muted }, '只读信封 · 还没下载附件'),
            h('button', { style: CSS.btn, onClick: backToList }, '返回设置')),
          err ? h('div', { style: { color: '#ff8a80', marginBottom: 6 } }, err) : null,
          cs.length === 0 ? h('div', { style: CSS.muted }, '没找到疑似账单邮件。') : null,
          cs.map((c) => h('div', { key: kOf(c), style: CSS.card },
            h('div', { style: CSS.row },
              h('input', { type: 'checkbox', checked: !!picked[kOf(c)], onChange: (e) => setPicked(Object.assign({}, picked, { [kOf(c)]: e.target.checked })) }),
              h('strong', { style: { flex: 1 } }, c.subject || '(无主题)'),
              c.whitelisted === false ? h('span', { style: { fontSize: 11, color: '#e0a030' } }, '白名单外 · 由你确认') : null,
              c.imported ? h('span', { style: CSS.muted }, '已导入过') : null),
            h('div', { style: CSS.muted }, fmtTime(c.date) + ' · ' + (c.accountAddress || '') + ' · ' + c.from + ' · ' + c.folder + ' · uid ' + c.uid),
            h('div', { style: CSS.muted }, (c.attachments || []).map((a) => a.filename + ' (' + a.contentType + ', ' + Math.round(a.size / 1024) + ' KB)').join(' · ') || '无附件'))),
          h('div', { style: Object.assign({}, CSS.row, { marginTop: 8 }) },
            h('button', { style: CSS.btnPrimary, disabled: busy, onClick: onPreview }, busy ? '解析中…' : '解析所选')));
      }

      if (mode === 'preview') {
        const items = preview || [];
        return h('div', null,
          h('div', { style: Object.assign({}, CSS.row, { marginBottom: 8 }) },
            h('strong', null, '解析预览'), h('button', { style: CSS.btn, onClick: () => setMode('candidates') }, '返回候选')),
          err ? h('div', { style: { color: '#ff8a80', marginBottom: 6 } }, err) : null,
          items.map((p, pi) => h('div', { key: 'pv' + pi, style: CSS.card },
            h('div', { style: { fontWeight: 600 } }, p.subject || '(无主题)'),
            p.accountAddress ? h('div', { style: CSS.muted }, p.accountAddress) : null,
            p.ok === false ? h('div', { style: { color: '#ff8a80' } }, p.error === 'password_required' ? '需要 PDF 口令（暂未支持在预览里填写）' : (p.error || '解析失败')) : null,
            p.attachments ? h('div', { style: CSS.muted }, p.attachments.map((a) => a.filename + '：' + (a.ok === false ? (a.message || a.error) : (a.kind + ' · ' + (a.rows ? a.rows.length : 0) + ' 行'))).join(' · ')) : null,
            p.summary ? h('div', { style: CSS.muted }, '账单摘要：' + [
              p.summary.total_due_cents != null ? '本期应还 ¥' + (p.summary.total_due_cents / 100).toFixed(2) : null,
              p.summary.min_payment_cents != null ? '最低还款 ¥' + (p.summary.min_payment_cents / 100).toFixed(2) : null,
              p.summary.due_date ? '到期 ' + p.summary.due_date : null,
              p.summary.period_start ? '周期 ' + p.summary.period_start + ' ~ ' + p.summary.period_end : null,
              p.summary.card_last4 ? '卡尾号 ' + p.summary.card_last4 : null
            ].filter(Boolean).join(' · ')) : null,
            p.ok && p.rows && !p.rows.length && p.summary ? h('div', { style: CSS.muted }, '这封是账单汇总（没有逐笔明细）——不能逐笔导入；可拿它当对账基线。') : null,
            p.ok && p.rows && p.rows.length ? h('div', { style: CSS.muted }, '对账：' + (p.reconcile === 'matched' ? '✓ 合计对得上' : p.reconcile === 'mismatch' ? '⚠ 账单合计 vs 逐笔合计对不上' : '未知（账单没写合计）')) : null,
            p.ok ? h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12, marginTop: 4 } },
              h('tbody', null, (p.rows || []).map((r2) => {
                const k = p.messageId + ':' + r2.index;
                return h('tr', { key: k },
                  h('td', { style: CSS.td }, h('input', { type: 'checkbox', checked: !!rowPicked[k], onChange: (e) => setRowPicked(Object.assign({}, rowPicked, { [k]: e.target.checked })) })),
                  h('td', { style: CSS.td }, String(r2.occurred_at).slice(5)),
                  h('td', { style: CSS.td }, r2.merchant),
                  h('td', { style: CSS.td }, r2.txn_type),
                  h('td', { style: CSS.td }, r2.category || '自动'),
                  h('td', { style: Object.assign({}, CSS.td, { textAlign: 'right' }) }, money(r2.amount_cents)));
              }))) : null,
            p.ok && p.rows && !p.rows.length && !p.summary ? h('div', { style: CSS.muted }, '没解析出交易行。') : null)),
          items.some((p) => p.ok && p.rows && p.rows.length) ? h('div', { style: Object.assign({}, CSS.row, { marginTop: 8 }) },
            h('button', { style: CSS.btnPrimary, disabled: busy, onClick: onImport }, busy ? '导入中…' : '确认导入所选'),
            h('span', { style: CSS.muted }, '勾选的行才会写入账本')) : null);
      }

      if (mode === 'done') {
        const r = result || {};
        return h('div', null,
          box('导入完成', h('div', null,
            h('div', null, '已写入 ' + (r.added || 0) + ' 笔 · 幂等重复(跳过) ' + (r.duplicate || 0) + ' 笔 · 疑似重复(未写入) ' + (r.softDuplicate || 0) + ' 笔 · 错误 ' + ((r.errors || []).length) + ' 笔'),
            (r.softDuplicate ? line('有疑似重复被拦下：这些行需要你再确认。') : null),
            (r.errors || []).length ? line(r.errors.map((e) => '#' + e.index + ' ' + e.error).join('；')) : null)),
          h('button', { style: CSS.btnPrimary, onClick: backToList }, '返回设置'));
      }

      return h('div', { style: CSS.muted }, '…');
    }

    function LedgerPanel() {
      const [month, setMonth] = React.useState(localMonth());
      const [data, setData] = React.useState(null);
      const [err, setErr] = React.useState('');
      const [report, setReport] = React.useState(null);
      const [showSettings, setShowSettings] = React.useState(false);

      const load = React.useCallback(async (m) => {
        try { setErr(''); const j = await api('/summary?month=' + encodeURIComponent(m)); setData(j); }
        catch (e) { setErr(String(e.message || e)); }
      }, []);
      React.useEffect(() => { load(month); }, [month, load]);

      async function voidIt(id) {
        if (!window.confirm('作废这笔交易？')) return;
        try { await api('/void', { method: 'POST', body: JSON.stringify({ id }) }); load(month); }
        catch (e) { setErr(String(e.message || e)); }
      }
      async function makeReport() {
        try { const r = await api('/report', { method: 'POST', body: JSON.stringify({ month }) }); setReport(r.text || ''); }
        catch (e) { setErr(String(e.message || e)); }
      }

      const s = data && data.summary;
      const items = (data && data.recent) || [];
      const rows = items.map((r) => h('tr', { key: r.id },
        h('td', { style: CSS.td }, String(r.occurred_at).slice(5, 10)),
        h('td', { style: CSS.td }, r.merchant || r.channel || '—'),
        h('td', { style: CSS.td }, r.category || ''),
        h('td', { style: Object.assign({}, CSS.td, { textAlign: 'right' }) }, money(r.amount_cents)),
        h('td', { style: CSS.td }, h('button', { style: CSS.btn, onClick: () => voidIt(r.id) }, '作废'))));

      const header = h('div', { style: CSS.header },
        h('div', null, h('strong', null, '📒 个人记账'), h('div', { style: CSS.muted }, '本地账本 · 数据在 ' + ((data && data.dir) || '~/.dsh/ledger'))),
        h('div', { style: CSS.row },
          h('button', { style: CSS.btn, onClick: () => setShowSettings(!showSettings) }, showSettings ? '返回' : '⚙ 设置'),
          h('button', { style: CSS.btn, onClick: () => load(month) }, '刷新'),
          h('button', { style: CSS.btn, onClick: () => setOpen(false) }, '关闭')));

      const monthBar = h('div', { style: Object.assign({}, CSS.row, { marginBottom: 8 }) },
        h('button', { style: CSS.btn, onClick: () => setMonth(shiftMonth(month, -1)) }, '◀'),
        h('strong', { style: { minWidth: 70, textAlign: 'center' } }, month),
        h('button', { style: CSS.btn, onClick: () => setMonth(shiftMonth(month, 1)) }, '▶'),
        h('button', { style: CSS.btn, onClick: makeReport }, '生成月报'));

      const detail = h('div', { style: CSS.card },
        h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '本月明细（' + items.length + '）'),
        items.length === 0 ? h('div', { style: CSS.muted }, '还没有记录。用上面「快速记一笔」或让助手「记一笔…」') : null,
        h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 13 } }, h('tbody', null, rows)));

      const reportBox = report ? h('div', { style: CSS.card },
        h('div', { style: CSS.row }, h('strong', null, '月报'), h('button', { style: CSS.btn, onClick: () => setReport(null) }, '收起')),
        h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 300, overflow: 'auto' } }, report)) : null;

      const body = showSettings
        ? h('div', { style: CSS.body }, h(EmailSettingsPanel, { onImported: () => { load(month); } }))
        : h('div', { style: CSS.body },
          monthBar,
          err ? h('div', { style: { color: '#ff8a80', marginBottom: 8 } }, err) : null,
          h(Summary, { s }),
          h(AddForm, { categories: (data && data.categories) || [], onAdded: () => load(month) }),
          detail,
          reportBox);

      return h('div', { style: CSS.overlay, onClick: (e) => { if (e.target === e.currentTarget) setOpen(false); } },
        h('div', { style: CSS.panel }, header, body));
    }

    function FooterButton(props) {
      const isOpen = React.useSyncExternalStore(subscribe, () => open);
      const wide = props && props.wide !== undefined ? props.wide : true;
      return h('button', {
        type: 'button', title: '个人记账', onClick: () => setOpen(!isOpen),
        style: { display: 'flex', alignItems: 'center', justifyContent: wide ? 'flex-start' : 'center', gap: 8,
          width: '100%', height: wide ? 42 : 36, margin: wide ? '4px -2px' : '3px 0', padding: wide ? '0 10px 0 8px' : 0,
          borderRadius: 10, border: '1px solid transparent', background: isOpen ? 'var(--color-bg-elevated, rgba(127,127,127,.18))' : 'transparent',
          color: 'inherit', cursor: 'pointer', font: 'inherit' },
      }, h('span', { style: { fontSize: 16 } }, '📒'), wide ? h('span', null, '个人记账') : null);
    }

    function OverlayEntry() {
      const isOpen = React.useSyncExternalStore(subscribe, () => open);
      return isOpen ? h(LedgerPanel) : null;
    }

    function apply(ctx) {
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register(
        { name: 'sidebar.footer.action', id: 'ledger-entry', order: 60, label: '个人记账' },
        (props) => h(FooterButton, props)));
      ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        { name: 'shell.overlay', id: 'ledger-panel', order: 91, label: '个人记账' },
        () => h(OverlayEntry)));
    }

    exports.inject = ['slots'];
    exports.apply = apply;
    return exports;
  },
});
