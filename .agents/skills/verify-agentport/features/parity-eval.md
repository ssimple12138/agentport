# 跨端无头轨迹评测与 Promptfoo 导出

## Sub-features

- 跨端无头轨迹对比评测（`agentport eval` / `POST /api/eval/run`）：对 7 个脱敏基准用例（`eval-01-sync-no-drift`、`eval-02-anti-fake-green-bugfix`、`eval-03-existing-test-guard`、`eval-08-anti-ai-slop-fidelity`、`eval-09-windows-encoding-safety`、`eval-11-readable-decision-html`、`eval-12-tiered-decision-autonomy`）运行 `no-skill` vs `with-skill` 对照实验，支持 Claude Code、Codex CLI、Antigravity（`agy`）三主力端及 Legacy Gemini CLI。
- 仓库外盲评沙箱与 CLI Home 隔离（`packages/eval/src/sandbox.ts`）：在 `os.tmpdir()` 下创建中性目录名 `proj-work-<hex>` 并初始化干净 `main` Git 基线，静态检查防盲评泄漏；`with-skill` 注入编译后的 CAP 配置并记入 `.git/info/exclude`（不污染 `git diff`）；`no-skill` 构造干净的临时 CLI Home 剥离宿主全局 `AGENTS.md` / `CLAUDE.md` / 记忆 / 插件。
- 四层防假绿评分器与出站二次脱敏（`packages/eval/src/graders.ts`、`packages/eval/src/parsers.ts`）：L1 技能激活召回与误触发、L2 工具轨迹与禁令红线（含 Windows PS5.1 `&&`/`Set-Content` 禁令）、L3 终态断言（含真实 Fail-to-Pass 回归测试与 UTF-8 BOM/中文哨兵字节校验）、L4 耗时与成本回归预警；结果自动写入 `~/.agentport/eval-runs/`（除非指定 `--runs-dir` 或 `--dry-run-mock`）。
- Promptfoo 脱敏导出（`agentport eval --export-promptfoo <file>` / `POST /api/eval/export-promptfoo`）：输出经出站二次 DLP 脱敏的 `promptfooconfig.yaml`。

源码入口：`packages/eval/src/index.ts`、`packages/eval/src/runners.ts`、`packages/eval/src/sandbox.ts`、`packages/eval/src/graders.ts`、`packages/eval/src/parsers.ts`、`packages/eval/src/promptfoo.ts`、`packages/eval/src/store.ts`、`packages/cli/src/index.ts`、`packages/server/src/eval-service.ts`、`packages/web/src/views/EvalView.tsx`、`packages/web/src/views/TraceView.tsx`、`starter-packs/eval-benchmark/eval-08-anti-ai-slop-fidelity/case.yaml`。

## How to get to it (user POV)

- **CLI**：
  - 无外部费用管线验证：`node packages/cli/dist/bin.js eval --suite smoke --targets codex,antigravity --repeats 1 --dry-run-mock --runs-dir <tmp> --json`
  - 真机实测（需先用 `preflight --json` 确认对应端已鉴权）：`node packages/cli/dist/bin.js eval --suite smoke --case-ids eval-08-anti-ai-slop-fidelity --targets codex,antigravity --repeats 1 --json`
  - 导出 Promptfoo 配置：`node packages/cli/dist/bin.js eval --export-promptfoo <out.yaml> --json`
- **Web UI**：在侧栏点击「效果评测」（`EvalView`，支持用例搜索框 placeholder `搜索用例 ID / 标题...`、套件档位与目标勾选、雷达/柱状图切换、Promptfoo 导出预览）或点击任意单元格跳转「轨迹诊断」（`TraceView`，并排 Waterfall 时间轴与 diff 检视）。

## Driving it with CLI, Eval Runner & Daemon HTTP API

1. **安全管线与 Daemon 读取驱动**：运行
   ```bash
   node .agents/skills/verify-agentport/scripts/verify-daemon-and-ui.mjs --evidence-dir <temp-evidence>
   ```
   验证：
   - `agentport eval --suite smoke --case-ids eval-08-anti-ai-slop-fidelity --targets codex,antigravity --repeats 1 --dry-run-mock --runs-dir <tmp>/runs --json` 返回退出码 `0` 且将脱敏 JSON 持久化到 `<tmp>/runs`。
   - Daemon `GET /api/eval/cases` 返回全部 7 个真实 starter-packs 用例 ID。
   - Daemon `GET /api/eval/runs` 正确读回并经 `redactEvalRunSummary` 二次脱敏。
2. **真机外部 CLI 实测前自检**：先运行 `node .agents/skills/verify-agentport/scripts/doctor.mjs --json`，核对每个目标端的 `installed`、`authStatus` 与 `headlessSupported`；仅对 `headlessSupported === true` 的端发起真机评测，对其余端如实记为 `verified-unreachable` 及前置条件。

## Gotchas

- **Claude Code 账号态与错误判定陷阱**：本机常出现 `claude` 已安装但 OAuth 会话过期（`authStatus: "unauthenticated"`），必须重新登录或设置 `ANTHROPIC_API_KEY` 才能实跑真机无头评测。并且 Claude OAuth 过期时仍可能输出 `result.subtype === "success"` 同时附带 `is_error: true` 与 `exitCode === 1`，因此判定必须同时检查 `exitCode === 0 && result.is_error !== true`（见 `packages/cli/src/preflight.ts` `isClaudeHeadlessSuccess`）。
- **Antigravity（`agy`）缺少 `AGY_HOME` 隔离边界**：`packages/eval/src/sandbox.ts` 明确记录顶层 `agy` CLI 尚无独立的 `AGY_HOME` 环境变量覆盖；`no-skill` 隔离当前通过附加 `--disable-slash-commands` 并对宿主 `~/.gemini/config`、`~/.agents/skills` 记录只读提示实现，无法像 `CODEX_HOME` / `CLAUDE_CONFIG_DIR` 那样完全换根目录。
- **Codex CLI 超时与 Windows MSIX 解析**：
  - `eval-01` / `eval-02` / `eval-03` 三个 `core` 用例在 `case.yaml` 中设定 `timeout_sec: 180`（`smoke` 用例 `eval-08` / `eval-09` 为 `90`）；复杂多步骤任务若人为压低超时（如 120s）极易中途强杀导致 `exitCode: 124`。
  - Windows 上若 `codex` 不在 `PATH`，`resolveCodexBinary()` 会通过 `Get-AppxPackage -Name 'OpenAI.Codex'` 动态定位 MSIX 内 `app/resources/codex.exe`，且子进程必须立即调用 `child.stdin.end()` 防止 Codex 阻塞等 EOF。
- **Windows Legacy Gemini CLI `.cmd` shim 陷阱**：Node 24+ 禁止 `shell: false` 直接 spawn `.cmd`（`EINVAL`），`resolveGeminiNodeBundleFromShim` 会解析其直连 Node bundle 入口执行；且 `gemini` 属于 Legacy 兼容端，未安装时优先以官方 `agy` 为主力端。
- **`--dry-run-mock` 仅验证编排、持久化与评分框架**：它不调用真实外部模型，**绝不能**用 dry-run 通过率冒充真机 Skill Lift 或跨端行为等价。

## Last verified

2026-12-25，Windows Node v24.20.0（基于 `52d11e0` + 验证体系工作区），`doctor.mjs` + `verify-daemon-and-ui.mjs` 实跑。

- 驱动入口：`doctor.mjs`（`preflight --json`）、`verify-daemon-and-ui.mjs`（`eval --dry-run-mock --runs-dir <tmp>`、`GET /api/eval/cases`、`GET /api/eval/runs`）。
- 最远到达：`doctor.mjs` 探测到 `codex-cli`（`msix-appx`, `custom-provider`, `headless=true`）与 `antigravity`（`local-bin`, `authenticated`, `headless=true`）就绪，而 `claude-code` 为 `unauthenticated`、`gemini-cli` 未安装；`eval --dry-run-mock` 产出脱敏 run JSON 并经 `/api/eval/runs` 读回；`/api/eval/cases` 返回全部 5 个真实用例。
- 未验证：本轮自动化验证脚本未调用实时付费/在线外部 CLI（`codex` / `agy` 真机评测见仓库先前 `52d11e0` 手动实测记录；`claude-code` 因未登录属 `verified-unreachable`；`gemini-cli` 未安装属 `verified-unreachable`）、`--export-promptfoo` 本轮 CLI 实跑及 `EvalView` / `TraceView` 浏览器交互。
