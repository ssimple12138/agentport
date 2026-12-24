# agentport

> Extract your coding-agent habits, compile them safely across **Claude Code**, **Codex CLI**, **Gemini CLI**, and **Antigravity** with explicit degradation reporting, enforce fail-closed DLP privacy gates, and verify behavioral parity.
>
> 把你的 AI 协作规则、Skill、Hook 与 MCP 习惯抽象为统一中间表示（CAP），以**显式降级**安全编译到 Claude Code / Codex CLI / Gemini CLI / Antigravity 四端，配合五道防线 Fail-Closed DLP 门禁与无损快照回滚，告别静默失效。

---

## 30-Second Read-Only Health Check / 30 秒只读体检

Run a zero-write diagnostic across your local agent configurations and current workspace:

```bash
npx agentport scan --workspace .
```

What `agentport scan` catches out of the box (without modifying a single file):

1. **Rule Budget Overflow (24 KB / 20k tokens)**: Detects `AGENTS.md` / `GEMINI.md` files silently truncated past Antigravity's 24,000-byte per-file limit, plus aggregate budget overflow and Rule-hijacking of `disable-model-invocation: true` skills.
2. **Hook Protocol & Windows Matcher Traps**: Flags `Bash`-only matchers missing `PowerShell` on Windows, missing workspace safety hooks in target clients, and fail-open Antigravity hooks lacking camelCase protojson wrappers.
3. **Hardcoded Host Paths & Broken Plugin Rule Names**: Finds `~/.claude/` or `~/.codex/` paths hardcoded inside portable skills and non-standard plugin rule filenames.
4. **Duplicate & Competing Skill Triggers**: Surfaces shadowing skills, explicit `supersedes` conflicts, and high-overlap trigger descriptions.
5. **Unbridged Team Skills**: Detects workspace `.codex/skills/` directories invisible to Antigravity due to missing `.agents/skills.json`.
6. **Stale Skill Mirrors & Unscoped Rule Pollution**: Flags mismatched skill mirrors (`.codex/skills/` vs `.claude/skills/`) and unscoped rules dumped into always-on `.claude/rules/`.
7. **MCP CDP Attach Conflicts & Unportable Features**: Detects workspace `--browserUrl` CDP attach conflicts with global browser plugins, plus non-portable features like `statusLine` or async `Stop` hooks.

---

## Why Simple File Copying Fails / 为什么直接拷贝配置会静默失效

| Capability | Claude Code | Codex CLI | Gemini CLI | Antigravity | Compiler Strategy |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Always-on Core Rules (L0)** | `Native` | `Native` | `Native` | `Adapted` (24 KB cap) | Enforce byte/token budgets + split advice |
| **Scoped `paths:` Rules (L1)** | `Native` | `Adapted` | `Emulated` | `Adapted` | Never dump unscoped rules into `.claude/rules/` |
| **Progressive Skills (`SKILL.md`)** | `Native` | `Native` | `Native` | `Native` | Expand `{{SKILL_ROOT}}`, detect `supersedes` conflicts, bridge via `skills.json` |
| **Sync Safety Hooks (`PreToolUse`)** | `Native` | `Adapted` | `Native` | `Adapted` | Auto-expand `Bash\|PowerShell` on Windows; wrap AGY hooks (`exit 2` → `exit 0 deny`) |
| **Async `Stop` Hooks** | `Native` | `Emulated` | `Emulated` | `Emulated` | Yellow warning; prevent blocking main loop |
| **Subagents & `model_tier`** | `Native` | `Adapted` | `Emulated` | `Adapted` | Explicit tier mapping; fail fast on unregistered model names |
| **MCP (`launch` vs `attach_endpoint`)** | `Native` | `Adapted` | `Native` | `Native` | JSON/TOML conversion + CDP port conflict detection |
| **Live `statusLine`** | `Native` | `Unsupported` | `Unsupported` | `Unsupported` | Explicit red `Unsupported` report (no fake parity) |

---

## CLI Commands / 核心命令

```bash
# 1. Probe installed CLIs, versions, and headless JSONL capabilities
agentport preflight [--json]

# 2. 30-second read-only configuration audit across 4 clients + workspace
agentport scan [--workspace <dir>] [--json]

# 3. Scaffold a Canonical Agent Profile (CAP) starter directory
agentport init [--dir <path>]

# 4. Compile & preview cross-agent sync (defaults to --dry-run)
agentport sync --profile <dir> --targets claude,codex,gemini,antigravity --dry-run
agentport sync --profile <dir> --targets claude,codex,gemini,antigravity --apply

# 5. Byte-level lossless rollback from a sync snapshot
agentport rollback --snapshot <id>

# 6. Five-layer fail-closed DLP gate (non-zero exit code on findings)
agentport dlp-check <path> [--env-private <file>] [--blocklist <file>]
```

---

## Five-Layer Fail-Closed DLP / 五道防线隐私门禁

1. **Full-Carrier & Symlink Boundary Scan**: Scans markdown, scripts, JSON/TOML/YAML, and rejects symlinks escaping the allowed root.
2. **Multi-Layer Secret, PII, Dynamic Value & Encoding Inspection**: High-entropy secret detection, structured PII/home-path/RFC1918 regexes, exact-value matching against `.env.private`, Base64/Hex/URL decoding re-inspection, local blocklists, and binary file blocking.
3. **Template Variable Separation**: Suggests replacing hardcoded config values with `${AGENTPORT_*}` placeholders backed by local private env files.
4. **Outbound Secondary Redaction (`redactOutbound`)**: Reusable sanitizer for Eval traces, git diffs, SQLite snapshots, and exports.
5. **Fail-Closed Gate & Hash-Pinned Allowlist**: Granular allowlists bind `file + sha256 + ruleId + match`; any file edit immediately invalidates stale allowlist entries.

---

## Monorepo Architecture / 仓库结构

```text
agentport/
├── packages/
│   ├── core/          # CAP Zod schema, rule budget & hijack checker, 5-layer DLP, manifest & rollback
│   ├── adapters/      # TargetAdapter interface, 4 client compilers, explicit degradation matrix, scanner
│   ├── cli/           # agentport CLI (preflight, scan, init, sync, rollback, dlp-check)
│   ├── eval/          # (Reserved) Cross-agent headless JSONL trace eval harness
│   ├── ingestor/      # (Reserved) Local history & Git habit extractor
│   ├── server/        # (Reserved) Local Hono daemon + SSE + SQLite
│   └── web/           # (Reserved) Local Vite + React + shadcn/ui workbench
└── starter-packs/     # (Reserved) Sanitized L1 templates & eval benchmarks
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
