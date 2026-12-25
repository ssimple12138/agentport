# agentport Feature Map

本目录是 `verify-agentport` 的仓库内验证真源，覆盖 `agentport` 全部 6 个核心模块与 5 个使用面（CLI、本地 Daemon HTTP API、5 视图 Web UI、跨端 Eval Runner、自包含 HTML 证据报告）。

## 启动与自检

1. 确认构建产物与运行环境健康（只读）：
   ```bash
   pnpm build
   node .agents/skills/verify-agentport/scripts/doctor.mjs
   ```
2. 校验 Feature Map 覆盖表、4 个必需二级标题、源码路径与 `SKILL.md` 编码：
   ```bash
   node .agents/skills/verify-agentport/scripts/check-featuremap.mjs
   ```
3. 端到端实跑隔离验证脚本（证据保留在仓库外 `--evidence-dir`）：
   ```bash
   node .agents/skills/verify-agentport/scripts/verify-cli-and-dlp.mjs --evidence-dir <temp-evidence>
   node .agents/skills/verify-agentport/scripts/verify-daemon-and-ui.mjs --evidence-dir <temp-evidence>
   ```
4. 如需人工检视或浏览器驱动 5 视图 Web UI，使用隔离端口启动：
   ```bash
   node packages/cli/dist/bin.js ui --port 0 --no-open --runs-dir <temp-runs> --home <temp-home>
   ```
   打开 stdout 打印的一次性 `http://127.0.0.1:<port>/auth/exchange?token=...` 完成 `HttpOnly; SameSite=Strict` Cookie 换取后，再访问 `/` 与 `/api/*`。

## 覆盖表

状态依次为「未建」「已写（查源）」「部分实跑」「已实跑」。只有取得当前分支实际驱动证据才填「上次实跑提交」，并必须在对应功能文件的 `## Last verified` 写齐 `- 驱动入口：`、`- 最远到达：`、`- 未验证：` 三行（`check-featuremap.mjs` 强制校验）。

| 模块 | 文件 | 使用面 | 驱动方式 | 实跑状态 | 上次实跑提交 | 已知 Gotchas 摘要 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 资产只读扫描与五道防线 DLP | [scan-and-dlp](scan-and-dlp.md) | CLI (`scan`/`dlp-check`)、Daemon (`POST /api/scan`)、Web UI (`ScanView`) | `verify-cli-and-dlp.mjs`、`verify-daemon-and-ui.mjs` | 已实跑（CLI + API） | `52d11e0` + 验证体系 | 合成负例秘密须运行时拼接避免污染源码；规则预算以 24 KB / 20k tokens 为硬上限 |
| 本地习惯与 Git/CNB 萃取审批 | [habit-ingest](habit-ingest.md) | CLI (`ingest`)、Daemon (`POST /api/ingest/*`)、Web UI (`IngestView`) | `verify-cli-and-dlp.mjs`（隔离只读）、Daemon HTTP API | 部分实跑（隔离 CLI 只读） | `52d11e0` + 验证体系 | `--with-cnb` 依赖外部只读 CNB CLI；审批落盘对 L1 执行 Fail-Closed DLP 拦截 |
| 跨端编译、显式降级与回滚 | [cross-agent-sync](cross-agent-sync.md) | CLI (`init`/`sync`/`rollback`)、Daemon (`POST /api/sync/*`)、Web UI (`SyncView`) | `verify-cli-and-dlp.mjs` | 已实跑（CLI 全闭环） | `52d11e0` + 验证体系 | `--dry-run` 须核对 0 文件副作用；单目标与多目标 manifest 文件名不同；`statusLine` 非 Claude 端显式 `Unsupported` |
| 跨端无头轨迹评测与 Promptfoo | [parity-eval](parity-eval.md) | CLI (`eval`)、Daemon (`/api/eval/*`)、Web UI (`EvalView`/`TraceView`) | `verify-daemon-and-ui.mjs`（dry-run + API）、实机 CLI opt-in | 部分实跑（dry-run + API） | `52d11e0` + 验证体系 | Claude 需有效登录态或 `ANTHROPIC_API_KEY`；`agy` 无 `AGY_HOME` 仅靠 `--disable-slash-commands`；Codex core 用例需 >=180s 超时 |
| 自包含零 CDN HTML 证据报告 | [evidence-report](evidence-report.md) | CLI (`report`)、`@agentport/eval` 报告生成器 | `verify-daemon-and-ui.mjs` | 已实跑（CLI + HTML 核验） | `52d11e0` + 验证体系 | 严格零外部 CDN；XSS/危险链接转义且二次 DLP 脱敏；截图仅支持有效图片后缀或 data URI |
| 加固本地 Daemon 与 5 视图工作台 | [web-workbench](web-workbench.md) | CLI (`ui`)、Daemon HTTP/SSE、5 视图 Web UI + 浮层 | `verify-daemon-and-ui.mjs`、浏览器/CDP | 部分实跑（Daemon 安全 + API + 静态资源） | `52d11e0` + 验证体系 | 仅绑 `127.0.0.1`；Token 仅限消费一次；Daemon 离线时前端自动回退演示预览，勿误把 demo 数据当真机数据 |
