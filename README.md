# dsh-plugin-ledger

DSH 的记账助手插件：本地 CSV 账本 + 可重建 SQLite 索引 + 侧边栏「📒 个人记账」入口 + ledger_* Agent 工具 + 可选邮箱账单识别。

## 目录
- lib/core.mjs          纯 Node 逻辑（CSV / 索引 / 去重 / 查询 / 月报 / 微信 CSV 导入）
- lib/email.mjs         邮箱账单（可选、默认关）：设置 / IMAP 扫描 / PDF·HTML·CSV 解析 / 预览 / 导入
- lib/index.mjs         Host 插件：工具 + systemPrompt + /api/ledger/*
- lib/client.js         浏览器端：sidebar.footer.action + shell.overlay 面板（含 ⚙ 设置）
- test/                 node:test 单测（core 12、api 3、tools 3、email 12）

## 数据目录 ~/.dsh/ledger
- YYYY/MM/DD.csv        事实，append-only
- index.db              SQLite 索引（可重建）
- rules.json            分类规则
- reports/YYYY-MM.md    月报快照
- email-settings.json   邮箱账单设置（非敏感）
- .secrets.json         邮箱授权码（chmod 600；Keychain CLI 在此环境不可用时的回退）
- email-scan-state.json / email-imports/*.json

## 邮箱账单识别（可选，默认关）
入口：DSH 侧边栏「📒 个人记账」→ 右上角「⚙ 设置」→「邮箱账单识别（可选）」。
填 邮箱地址 + 授权码（旁边有「如何获取授权码？」→ QQ/163/Gmail 步骤）→「测试连接并启用」。
高级：文件夹（默认 INBOX）、时间窗（默认 不限 / 全部）、发件人白名单（内置 16 个银行域名）、IMAP host:port。
支持多个邮箱：设置页是邮箱账号列表，`＋ 添加邮箱` 可添加多个；每个账号独立文件夹 / 时间窗 / 白名单 / 授权码。
启用后：「扫描此邮箱」或「扫描全部邮箱」→ 候选勾选 → 解析所选 → 预览 → 确认导入所选。

## 依赖
imapflow · mailparser · pdfjs-dist（pdfkit 为 dev，生成 PDF 测试夹具）

## 测试
    cd ~/dsh-ledger && node --test
