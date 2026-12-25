# dsh-plugin-ledger

[English](#english) · [简体中文](#简体中文)

## English

Local-first bookkeeping for DeepSeek Harness: record by a sentence or a screenshot, get automatic categories, monthly reports and queries; optional email statement ingestion.

**Your ledger stays on this computer** (`~/.dsh/ledger`). It is a per-day CSV ledger — readable, editable, and portable.

### What it does

- Record: say "lunch 35 WeChat" in a session, or send a payment screenshot → confirmation card → ledger entry
- Query: monthly spending / category breakdown / largest transaction / filter by merchant
- Monthly report: `reports/YYYY-MM.md` (net expense = expenses − refunds)
- Revise / void: corrections are recorded as a new entry; your history is never rewritten
- Two-level categories + rules; WeChat Pay CSV import
- Sidebar "📒 个人记账" panel: monthly overview · category breakdown · quick add · recent entries · report
- Optional email statement ingestion (off by default): read-only IMAP → candidates → parse PDF/HTML/CSV → preview → confirm import; multiple mailboxes supported
- **WeChat channel (recommended: connect dsh-im)**: send text, a voice message (WeChat's transcription), or a payment screenshot in WeChat — the same ledger tools record it
- **AI finance assistant**: ask DSH in plain language — "where did my money go this month?", "how does it compare with last month?", "how could I save?" — it reads the ledger, computes the numbers, and gives analysis and suggestions

### Safety boundaries

- The ledger, index and reports live in `~/.dsh/ledger` on this machine; no payment-platform integration, no cloud upload
- Email statement ingestion is off by default; it does not go online until you enable it
- The mailbox is read-only: no sending, deleting, or flag changes
- Only allowlisted bank domains are accepted; attachments are downloaded only after you tick a candidate
- Every import needs your confirmation; nothing is posted automatically
- Mailbox auth codes stay on this computer — never in chat or logs
- Text/images are sent to the model provider for recognition; the LLM only understands and explains — storage and arithmetic are done by local code

### Your data

- `YYYY/MM/DD.csv` — one file per day; the source of truth
- `reports/YYYY-MM.md` — monthly report snapshots
- `rules.json` — your category rules

The whole directory is plain text: copy it, back it up, or take it with you. Email statement settings and import history live here too; mailbox auth codes are kept separately on this computer and never committed.

### Development

- `lib/core.mjs` — pure Node logic: CSV / index / dedupe / query / reports / WeChat CSV
- `lib/email.mjs` — email statements: settings / IMAP / parsing / preview / import
- `lib/index.mjs` — DSH host plugin: tools + systemPrompt + `/api/ledger/*`
- `lib/client.js` — browser client: sidebar entry + overlay panel (with ⚙ Settings)
- Dependencies: imapflow, mailparser, pdfjs-dist; pdfkit for PDF test fixtures

    cd ~/dsh-ledger && node --test

### Install (plugin market)

In DSH: Plugins → Experimental "Custom plugin index" → Discover → Add index source:

    https://cdn.jsdelivr.net/gh/chng/dsh-plugin-ledger@main/market/index.json

Pick "记账助手 · 个人记账" → Install.

### License

MIT

---

## 简体中文

DeepSeek Harness 的本地记账插件：一句话或截图就能记账，自动分类、月报与查账；可选邮箱账单识别。

**你的账本只存在这台电脑上**（`~/.dsh/ledger`）。数据是按天 CSV，可读、可改、可带走。

## 能做什么

- 记账：会话里说「午饭 35 微信」或发一张支付截图 → 确认卡片 → 入账
- 查询：本月花多少 / 分类构成 / 最大一笔 / 按商户筛
- 月报：`reports/YYYY-MM.md`（净支出 = 支出 − 退款）
- 修订 / 作废：改动以新增记录的方式保存，历史不会被改写
- 两级分类 + 规则；微信支付账单 CSV 导入
- 侧边栏「📒 个人记账」面板：月概览 · 分类构成 · 快速记一笔 · 明细 · 月报
- 可选邮箱账单识别（默认关）：只读 IMAP → 候选 → 解析 PDF/HTML/CSV → 预览 → 确认导入；支持多个邮箱
- **微信渠道（推荐搭配 dsh-im）**：在微信里发文字、语音（微信语音转文字）或支付截图，也能记账
- **AI 财务助理**：用自然语言问 DSH「这个月钱花哪儿了」「比上月多多少」「怎么省」—— 它会查账、算数、给分析和建议

## 安全边界

- 账本、索引、月报都在本机 `~/.dsh/ledger`；不接支付平台、不上传云端
- 邮箱账单识别默认关闭，未启用不联网
- 邮箱只读：不发信、不删信、不改标签
- 只认白名单银行域名；你勾选候选后才下载附件
- 每一批导入都要你确认，不会自动入账
- 邮箱授权码只存本机，不进对话、不进日志
- 识别时文本 / 图片会发给模型服务商；LLM 只负责理解与解释，存储与算数由本地代码完成

## 你的数据

- `YYYY/MM/DD.csv` — 一天一个文件；事实来源
- `reports/YYYY-MM.md` — 月报快照
- `rules.json` — 你的分类规则

整个目录都是纯文本：可以复制、备份、带走。邮箱账单的设置与导入记录也在这里；邮箱授权码单独保存在本机，不会进入代码仓库。

## 开发

- `lib/core.mjs` — 纯 Node 逻辑：CSV / 索引 / 去重 / 查询 / 月报 / 微信 CSV
- `lib/email.mjs` — 邮箱账单：设置 / IMAP / 解析 / 预览 / 导入
- `lib/index.mjs` — DSH Host 插件：tools + systemPrompt + `/api/ledger/*`
- `lib/client.js` — 浏览器端：侧边栏入口 + 抽屉面板（含 ⚙ 设置）
- 依赖：imapflow、mailparser、pdfjs-dist；测试用 pdfkit 生成 PDF 夹具

    cd ~/dsh-ledger && node --test

## 安装（插件市场）

插件 → 实验性插件「自定义插件索引」→ 发现 → 添加索引源：

    https://cdn.jsdelivr.net/gh/chng/dsh-plugin-ledger@main/market/index.json

选「记账助手 · 个人记账」→ 安装。

## 许可

MIT
