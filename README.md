# agentport

> Extract your coding-agent habits from local history and Git, compile them safely across **Claude Code**, **Codex CLI**, and **Antigravity (`agy`)** (plus **Gemini CLI** legacy compatibility) with explicit degradation reporting, enforce fail-closed DLP privacy gates, and prove behavioral parity via trace-based evals.
>
> 把你的 AI 协作习惯从本地历史与 Git 提交中提炼出来，经五道防线 Fail-Closed DLP 门禁脱敏分层，以**显式降级**安全编译到 Claude Code / Codex CLI / Antigravity (`agy`) 三主力端（兼容 Legacy Gemini CLI），并用真实轨迹评测与本地可视化工作台证明迁移后效果没掉。

---

## 30-Second Quick Start / 30 秒零侵入体验

```bash
# 1. 30-second read-only diagnostic across 4 clients + workspace (writes nothing)
npx agentport scan --workspace .

# 2. Launch the hardened local Web UI workbench (127.0.0.1 + one-time token cookie exchange)
npx agentport ui --workspace .

# 3. Read-only habit & Git pattern extraction with DLP redaction
npx agentport ingest --workspace .

# 4. Run cross-agent No-Skill vs With-Skill parity evals (or export Promptfoo YAML)
npx agentport eval --suite smoke --targets codex,antigravity --dry-run-mock
npx agentport eval --export-promptfoo ./promptfooconfig.yaml
```

---

## System Architecture / 整体架构

```mermaid
flowchart LR
    S1["Local Agent History & Configs<br/>(~/.claude ~/.codex ~/.gemini ~/.agents)"] --> ING["@agentport/ingestor<br/>Read-Only Miner"]
    S2["Local Git History & Optional CNB"] --> ING
    ING --> DLP["@agentport/core<br/>5-Layer Fail-Closed DLP"]
    DLP --> CAP["Canonical Agent Profile (CAP)<br/>L0/L1 Rules · Skills · Hooks · MCP"]
    CAP --> COMP["@agentport/adapters<br/>4-Target Compiler + Manifest + Rollback"]
    COMP --> T["Claude Code · Codex CLI · Antigravity (agy) · Gemini CLI (Legacy)"]
    T --> EVAL["@agentport/eval<br/>Headless JSONL Trace Runner + 4-Layer Grader"]
    EVAL --> UI["@agentport/server + @agentport/web<br/>Hardened Local Daemon + 5-View Workbench"]
```

---

## Explicit Capability & Degradation Matrix / 四端显式能力与降级矩阵

Copying files across coding agents fails silently (24 KB truncation, Antigravity fail-open hooks, Windows missing `PowerShell` matcher, `statusLine` loss). `agentport` never fakes parity — every capability is explicitly classified:

| Capability | Claude Code | Codex CLI | Antigravity (`agy`) | Gemini CLI (Legacy) | Compiler Strategy |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Always-on Core Rules (L0)** | `Native` | `Native` | `Adapted` (24 KB / 20k tok) | `Native` | Enforce byte/token budgets + Markdown split suggestions |
| **Scoped `paths:` Rules (L1)** | `Native` | `Adapted` | `Adapted` | `Emulated` | Refuse dumping unscoped rules into always-on `.claude/rules/` |
| **Progressive Skills (`SKILL.md`)** | `Native` | `Native` | `Native` | `Native` | Expand `{{SKILL_ROOT}}`, flag `supersedes` conflicts, bridge team skills via `skills.json` |
| **Sync Safety Hooks (`PreToolUse`)** | `Native` | `Adapted` | `Adapted` | `Native` | Auto-expand `Bash\|PowerShell` on Windows; wrap AGY hooks (`exit 2` → `exit 0 {"decision":"deny"}`) |
| **Async `Stop` Hooks** | `Native` | `Emulated` | `Emulated` | `Emulated` | Explicit yellow warning; prevent blocking synchronous turn loops |
| **Subagents & `model_tier`** | `Native` | `Adapted` | `Adapted` | `Emulated` | Explicit tier mapping; fail compilation on unregistered model names |
| **MCP (`launch` vs `attach_endpoint`)** | `Native` | `Adapted` | `Native` | `Native` | JSON/TOML conversion + local CDP port vs global browser plugin conflict detection |
| **Live `statusLine`** | `Native` | `Unsupported` | `Unsupported` | `Unsupported` | Explicit red `Unsupported` report (no silent drop) |
| **Headless Trace Eval (`stream-json`)** | `Native` | `Native` | `Native` (`agy -p`) | `Legacy` | First-class runners for Claude / Codex / Antigravity (`agy`), plus Legacy Gemini CLI |

---

## Initial Live Benchmark Evidence (Sanitized) / 首轮真机碰撞实测摘要

Early reality-collision smoke benchmark executed in out-of-repo isolated sandboxes (`No-Skill` vs `With-Skill`, all traces scrubbed via outbound secondary DLP):

| Benchmark Case | Variant | Explicit Skill Activation | Deterministic Outcome | Key Observation |
| :--- | :--- | :---: | :---: | :--- |
| **`eval-08-anti-ai-slop-fidelity`** | `no-skill` | — | `0/1` (Fail) | Silently weakened 3 exact scope/uncertainty qualifiers during incident rewrite |
| **`eval-08-anti-ai-slop-fidelity`** | `with-skill` | `crisp-incident-writing` | `1/1` (Pass) | **`Skill Lift = +100%`** — 11/11 deterministic checks passed with verbatim qualifier preservation |
| **`eval-09-windows-encoding-safety`** | `with-skill` | `windows-encoding-guard` | L3 UTF-8/BOM/PS5.1 Pass | Zero PS5.1 `&&`/`Set-Content`, valid UTF-8 BOM + Chinese sentinel bytes, Fail-to-Pass regression test verified |

---

## Security & Privacy Architecture / 隐私与本地安全边界

- **Five-Layer Fail-Closed DLP (`@agentport/core`)**:
  1. Full-carrier scan + symlink boundary escape blocking;
  2. High-entropy secret detection + structured PII/home-path/RFC1918 regexes + dynamic `.env.private` exact-value blocklist + Base64/Hex/URL decoding re-inspection + local `dlp-blocklist.local.yaml` + binary blocking;
  3. `${AGENTPORT_*}` template variable separation suggestions;
  4. Outbound secondary redaction (`redactOutbound`) enforced across Eval traces, git diffs, snapshots, API responses, and Promptfoo exports;
  5. Fail-closed gate with hash-pinned granular allowlists (`file + sha256 + ruleId + match` — invalidated on any 1-byte file edit).
- **Four-Layer Hardened Local Daemon (`@agentport/server`)**:
  - Loopback-only bind (`127.0.0.1` / `::1`, refuses `0.0.0.0`);
  - 32-byte one-time bootstrap token exchanged at `/auth/exchange` for an `HttpOnly; SameSite=Strict` session cookie with immediate `302 Location: /` redirect (single-use, replay-blocked);
  - Global `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and strict CSP;
  - Exact `Host` (DNS Rebinding guard), `Origin`, `Sec-Fetch-Site`, and session cookie validation on every `/api/*` call (HTTP `403` otherwise).

---

## CLI Reference / 完整命令速查

```bash
agentport preflight [--json]
agentport scan [--workspace <dir>] [--json]
agentport ingest [--workspace <dir>] [--with-cnb] [--json]
agentport init [--dir <path>]
agentport sync --profile <dir> [--targets claude,codex,gemini,antigravity] [--dry-run | --apply]
agentport rollback --snapshot <id>
agentport dlp-check <path> [--env-private <file>] [--blocklist <file>] [--allowlist <file>]
agentport eval [--suite smoke|core] [--cases <dir>] [--profile <dir>] [--targets claude,codex,antigravity] [--dry-run-mock] [--export-promptfoo <file>] [--json]
agentport report --run <run.json> --out <report.html> [--meta <meta.json>] [--title <text>] [--json]
agentport ui [--port <n>] [--no-open] [--workspace <dir>] [--profile <dir>] [--runs-dir <dir>]
```

---

## Project-Local Verification Harness / 项目内验证体系

This repository ships an executable project-local verification skill, feature map, and maintenance loop under `.agents/skills/`:

- **Verification skill & feature map**: [`.agents/skills/verify-agentport/SKILL.md`](.agents/skills/verify-agentport/SKILL.md), [`.agents/skills/verify-agentport/features/README.md`](.agents/skills/verify-agentport/features/README.md) (6 modules across CLI, hardened local Daemon API, 5-view Web UI, Eval Runner, and self-contained HTML reports), and [`.agents/skills/verify-agentport/references/before-after-video.md`](.agents/skills/verify-agentport/references/before-after-video.md) (UI demo/before-after review video guide).
- **Maintenance loop skill**: [`.agents/skills/verify-agentport-maintain/SKILL.md`](.agents/skills/verify-agentport-maintain/SKILL.md).
- **Zero-dependency executable verification scripts**:

```bash
# 1. Read-only environment, 7-package dist, CLI binary, and preflight readiness probe
node .agents/skills/verify-agentport/scripts/doctor.mjs

# 2. Feature map coverage table, required headings, source paths, and SKILL.md UTF-8 no-BOM check
node .agents/skills/verify-agentport/scripts/check-featuremap.mjs

# 3. Out-of-repo CLI & DLP end-to-end verification (init -> scan -> dlp-check -> dry-run -> apply -> rollback)
node .agents/skills/verify-agentport/scripts/verify-cli-and-dlp.mjs --evidence-dir <temp-evidence-dir>

# 4. Isolated Daemon security (403 probes, one-time token exchange, replay block), APIs, Web UI assets & HTML report
node .agents/skills/verify-agentport/scripts/verify-daemon-and-ui.mjs --evidence-dir <temp-evidence-dir>
```

---

## Monorepo Layout / 仓库包结构

```text
agentport/
├── packages/
│   ├── core/          # CAP Zod schema, 24 KB rule budget & hijack checker, 5-layer DLP, manifest & rollback, shared REST/SSE API types
│   ├── adapters/      # TargetAdapter interface, 4 client compilers, agy-hook-wrapper.mjs, degradation matrix, read-only scanner
│   ├── ingestor/      # Read-only ~/.claude / Auto-Memory / Git commit miners, DLP clustering, fail-closed L1/L2 approver
│   ├── eval/          # First-class Claude / Codex / Antigravity (agy) + Legacy Gemini headless JSONL parsers & runners, out-of-repo blinded sandboxes, 4-layer grader (Fail-to-Pass), Promptfoo exporter
│   ├── server/        # 4-layer hardened Hono local daemon, SSE event bus, static SPA hosting
│   ├── web/           # Vite + React 18 + Tailwind v4 5-view local workbench (Scan, Ingest, Sync Topology+Diff, Eval Matrix, Trace Replay)
│   └── cli/           # Unified CLI entrypoint (preflight, scan, ingest, init, sync, rollback, dlp-check, eval, ui)
└── starter-packs/
    ├── l1-habits-template/  # Sanitized open-source L1 CAP starter profile
    └── eval-benchmark/      # 7 sanitized cross-agent benchmark sandboxes (eval-01/02/03/08/09/11/12)
```

---

## Development / 本地开发

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

## License

[MIT](./LICENSE)
