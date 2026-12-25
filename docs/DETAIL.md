# 记账助手 · 个人记账（dsh-plugin-ledger）

本地、纯文本事实源的私人记账层：CSV 按天分区（`~/.dsh/ledger/YYYY/MM/DD.csv`），SQLite 索引可全量重建，月度报告是派生 md。

## 用在哪

- DSH 侧边栏底部 **📒 个人记账** → 抽屉面板：本月净支出、分类构成、明细、快速记一笔、作废、生成月报。
- 会话里说「记一笔 / 这个月花了多少 / 看下月报」→ Agent 调 `ledger_*` 工具。

## 工具

`ledger_add`（强/软去重）、`ledger_query`、`ledger_summary`、`ledger_report`、`ledger_revise`、`ledger_void`、`ledger_rules`、`ledger_import_wechat`、`ledger_stats`。

## 数据

- `~/.dsh/ledger/YYYY/MM/DD.csv`：append-only 事实层（24 列契约，金额整数分）。
- `index.db`：可重建；删掉不影响账本。
- `rules.json`：分类规则。`reports/YYYY-MM.md`：月报快照。

## 边界

- 隐私：数据在本地；识别时文本/图片仍会发给模型服务商。
- 未做：账户余额对账、预算/周期支出、分类回溯、附件过期清理。

## 邮箱账单识别（可选，默认关）

- 入口：📒 个人记账 → ⚙ 设置 → 邮箱账单识别（可选）
- 最小表单：邮箱地址 + IMAP 授权码 + 「测试连接并启用」；授权码旁有「如何获取授权码？」（按邮箱域名显示 QQ / 163 / Gmail / 其他）
- 高级（默认折叠）：文件夹（默认 INBOX）、时间窗（默认 **不限**；可选 3/6/12 个月）、发件人白名单、IMAP host:port
- 启用前只做 IMAP 登录 + LIST（不读邮件）→ 确认卡 → 「确认启用」
- 启用后：扫描邮箱账单 → 候选（信封 only）→ 勾选 → 解析所选（PDF 文本层 / HTML / CSV）→ 预览对账 → 确认导入所选
- 幂等键：email:<messageId>:<rowhash>；写入 source=email
- 未启用时任何入口都不扫描；授权码不进对话 / 日志（存 ~/.dsh/ledger/.secrets.json，0600）
- 暂未做：加密 PDF 口令交互（返回 password_required）、卡→账户映射、每月自动检查

- 多邮箱：设置页 = 邮箱账号列表（每账号独立凭据 / 文件夹 / 时间窗 / 白名单）；可 ＋添加邮箱 / 编辑高级 / 停用 / 断开并删除；扫描此邮箱 / 扫描全部邮箱；候选带来源邮箱。
