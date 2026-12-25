# 本地习惯与 Git/CNB 萃取审批

## Sub-features

- 纯只读本地习惯挖掘（`agentport ingest` / `POST /api/ingest/run`）：扫描本地 Claude 历史（`history.jsonl`、`.claude.json`、Auto-Memory、`settings.json`）、跨端配置差异，以及工作区 Git 提交历史（多分支去重、统计 fix 与回归测试比例、重复纠偏信号）与可选的只读 CNB 探测（`--with-cnb`）。
- 确定性聚类与 DLP 脱敏：经 `@agentport/core` DLP 扫描与出站脱敏后，将原始信号聚类为 6 类候选项（`rule-l0`、`rule-l1`、`skill-draft`、`anti-pattern`、`hook-guard`、`eval-seed`），附带证据计数、置信度、估算字节数与 L1/L2 隐私分级建议。
- Fail-Closed 人工审批落盘（`POST /api/ingest/approve`）：按候选 ID 执行 `approve-l1` / `approve-l2` / `reject`（支持行内编辑 `editedContent`），写入前执行路径穿越拦截和虚拟文件 DLP 校验，支持对 `rules/L0-core.md` 锚点区块合并与 `anti-patterns.yaml`/`hooks.yaml` 按 `id` 幂等合并。

源码入口：`packages/ingestor/src/index.ts`、`packages/ingestor/src/claude-miner.ts`、`packages/ingestor/src/git-miner.ts`、`packages/ingestor/src/clusterer.ts`、`packages/ingestor/src/approver.ts`、`packages/cli/src/index.ts`、`packages/server/src/app.ts`、`packages/web/src/views/IngestView.tsx`。

## How to get to it (user POV)

- **CLI**：执行 `node packages/cli/dist/bin.js ingest [--workspace <dir>] [--home <dir>] [--with-cnb] [--max-commits <n>] [--env-private <file>] [--blocklist <file>] [--json]`。该命令始终只读，不会修改目标仓库或用户主目录。
- **Web UI**：在侧栏 `nav[aria-label="工作台视图"]` 点击「习惯萃取」（或 `Ctrl+K` 选择「运行本地习惯与 Git 萃取 (POST /api/ingest/run)」），查看提取统计与脱敏候选列表，逐条标记 L1 公开 / L2 私有 / 拒绝并提交审批。

## Driving it with CLI & Daemon HTTP API

1. **CLI 隔离只读驱动**：通过 `verify-cli-and-dlp.mjs` 或独立命令驱动：
   ```bash
   node packages/cli/dist/bin.js ingest --home <temp-home> [--workspace <temp-git-repo>] --json
   ```
   核实退出码 `0`、`runId` 以 `ingest-` 开头、`dlpResult.passed === true`，且目标目录无任何新增/改动文件。
2. **Daemon API 审批链路驱动**（在隔离临时目录内）：
   - 先用已鉴权 Cookie 调用 `POST /api/ingest/run`（传入临时 `homeDir` 与临时 `workspaceDir`），读取返回的 `runId` 与 `candidates`。
   - 调用 `POST /api/ingest/approve`，明确传入临时 `publicProfileDir` 与 `privateProfileDir`（切勿省略而写入真实 `~/.agentport/profiles`），核验 L1 含敏感内容时返回 `blockedByDlp: true` 且 0 文件落盘；干净候选批准后按相对路径落盘并阻止 `..` 路径穿越。

## Gotchas

- **缓存的 `runId` 仅存于当前 Daemon 进程内存**：`packages/server/src/app.ts` 最多保留最近 `MAX_STORED_INGEST_RUNS = 25` 条运行记录；重启 Daemon 后直接调用 `POST /api/ingest/approve` 且未附带内联 `candidates` 会返回 HTTP `404`。
- **`--with-cnb` 依赖外部只读环境**：本机未安装或未登录 CNB CLI 时不会阻断主流程，但 `stats.cnbPrsScanned` 为 `undefined` 且会在 `warnings` 中记录降级说明。
- **隐私默认边界**：在真实主目录执行 `ingest` 时可能读取大量个人历史条目；自动化验证必须始终传 `--home <temp-home>`，禁止把真实个人历史样本写入仓库或共享证据。
- **CLI 与 Web 的审批入口差异**：CLI `agentport ingest` 仅执行只读挖掘输出，实际审批写入（`approveIngestCandidates`）通过 Daemon `POST /api/ingest/approve` 与 `IngestView` 暴露。

## Last verified

2026-12-25，Windows Node v24.20.0（基于 `52d11e0` + 验证体系工作区），隔离临时主目录实跑。

- 驱动入口：`verify-cli-and-dlp.mjs` 内执行的 `node packages/cli/dist/bin.js ingest --home <temp-home> --json`。
- 最远到达：返回退出码 `0`、合法 `ingest-*` 运行 ID 与 `dlpResult.passed === true`，且对隔离目录零写副作用。
- 未验证：带真实 Git 历史提交的 `ingest --workspace <repo>`、`--with-cnb` 实网只读探针、`POST /api/ingest/approve` 真实落盘与 `IngestView` 浏览器交互审批。
