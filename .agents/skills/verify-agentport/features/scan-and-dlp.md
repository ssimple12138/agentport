# 资产只读扫描与五道防线 DLP

## Sub-features

- 30 秒只读跨端诊断扫描（`agentport scan` / `POST /api/scan`）：探测 Claude Code、Codex CLI、Gemini CLI、Antigravity 与目标工作区配置断层，检测 Antigravity 24,000 B 单文件规则预算与 20,000 token 聚合预算溢出、规则劫持、硬编码宿主路径、重复技能描述与 MCP/CDP 端口冲突。
- 五道防线 Fail-Closed DLP 门禁（`agentport dlp-check`）：全载体文本与符号链接越界拦截、已知密钥/高熵秘密/PII/内网 IP 与域名正则、Base64/Hex/URL 解码二次检测、`.env.private` 精确值黑名单、`dlp-blocklist.local.yaml` 本地黑名单、二进制文件拦截，以及绑定 `file + sha256 + ruleId + match` 的细粒度哈希白名单（任意 1 字节改动即失效）。
- 出站二次脱敏（`redactOutbound`）：对 `POST /api/scan` 的响应与路径统一剥离主目录和敏感模式。

源码入口：`packages/adapters/src/scanner.ts`、`packages/core/src/dlp.ts`、`packages/core/src/budget.ts`、`packages/cli/src/index.ts`、`packages/server/src/app.ts`、`packages/web/src/views/ScanView.tsx`、`packages/web/src/lib/scan-budget.ts`。

## How to get to it (user POV)

- **CLI**：在目标仓库或任意目录运行 `node packages/cli/dist/bin.js scan --workspace <dir> [--home <dir>] [--json]` 做只读体检；运行 `node packages/cli/dist/bin.js dlp-check <paths...> [--env-private <file>] [--blocklist <file>] [--allowlist <file>] [--json]` 做发布前隐私门禁。
- **Web UI**：进入 `agentport ui` 默认首屏即「资产扫描」（侧栏 `nav[aria-label="工作台视图"]` 中按钮「资产扫描」），可在输入框（placeholder：`可选：指定工作区路径（留空则扫描默认工作区与主目录）`）指定目录并触发只读扫描，或通过 `Ctrl+K` 命令面板选择「立即执行只读资产扫描 (POST /api/scan)」。

## Driving it with CLI & Daemon HTTP API

1. **端到端隔离驱动**：运行
   ```bash
   node .agents/skills/verify-agentport/scripts/verify-cli-and-dlp.mjs --evidence-dir <temp-evidence>
   ```
   验证三项可观察终态：
   - `scan --workspace <tmp>/ws --home <tmp>/home --json` 退出码 `0`，返回 `summary` 与 `findings`，且运行前后工作区文件树与 SHA-256 完全不变（证明只读 0 副作用）。
   - `dlp-check <tmp>/profile --json` 对干净 CAP 配置返回退出码 `0`、`passed: true`、`blockedCount: 0`。
   - `dlp-check <tmp>/dlp-negative --json` 对运行时动态拼接的合成秘密返回非零退出码 `2`、`passed: false`、`blockedCount >= 1`，并命中 `secret-api-sk-token`。
2. **Daemon API 驱动**：运行
   ```bash
   node .agents/skills/verify-agentport/scripts/verify-daemon-and-ui.mjs --evidence-dir <temp-evidence>
   ```
   携带有效 `agentport_session` Cookie 调用 `POST /api/scan`，断言 HTTP `200` 且返回经出站二次脱敏的 `ScanResponse`。
3. **全仓门禁复核**：对源码与验证技能目录执行：
   ```bash
   node packages/cli/dist/bin.js dlp-check packages/core/src packages/adapters/src packages/eval/src packages/ingestor/src packages/server/src packages/web/src packages/cli/src starter-packs README.md .agents/skills
   ```
   断言退出码 `0`、`blockedCount: 0`。

## Gotchas

- **切勿在测试脚本或文档源码中硬编码连续匹配的测试密钥字面量**：`dlp-check` 同时检查已知密钥正则与高熵字符串，负例测试必须在运行时通过低熵短片段拼接生成合成 Token，否则全仓 `dlp-check .agents/skills` 会拦截验证脚本本身。
- **规则预算口径**：Antigravity 单文件超过 24,000 B 报 `critical` 截断风险，所有常驻规则聚合超过 20,000 tokens 报 `error`；Web 端 `ScanView` 的预算进度条通过 `packages/web/src/lib/scan-budget.ts` 的 `extractScanBudgetMetrics` 从真实 `findings` 解析，干净扫描时返回 `null` / `ok` 而非伪造数值。
- **白名单哈希强绑定**：`--allowlist` 任一条目在对应文件改动 1 字节后即进入 `staleAllowlistEntries` 并恢复阻断，不会静默沿用旧豁免。
- **邮箱与示例路径豁免边界**：`packages/core/src/dlp.ts` 仅放行 `@example.com` / `@example.org` / `@example.net` / `@agentport.dev` / `@localhost` 及占位用户名，真实个人邮箱或宿主绝对路径会被直接拦截。

## Last verified

2026-12-25，Windows Node v24.20.0（基于 `52d11e0` + 验证体系工作区），隔离临时沙箱实跑。

- 驱动入口：`verify-cli-and-dlp.mjs`（`scan`、`dlp-check` 正反例）、`verify-daemon-and-ui.mjs`（`POST /api/scan`）、全仓 `dlp-check`（含 `.agents/skills`）。
- 最远到达：`scan` 返回结构化结果且工作区 SHA-256 零变动；`dlp-check` 干净配置 exit `0`、合成密钥 exit `2` 命中 `secret-api-sk-token`；`POST /api/scan` 返回 HTTP `200`；全仓 `dlp-check` 0 阻断。
- 未验证：`--env-private` 与 `--blocklist` 自定义文件组合、符号链接越界真实文件系统探针（由单元测试覆盖）、`ScanView` 真实浏览器筛选点击与预算条视觉布局。
