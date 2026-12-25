---
name: verify-agentport
description: Verify agentport end-to-end across all five user surfaces — CLI (preflight, scan, ingest, init, sync, rollback, dlp-check, eval, report), hardened 127.0.0.1 local Daemon API, 5-view Web UI workbench, cross-agent Eval Runner, and self-contained HTML evidence reports — in isolated sandboxes with verifiable evidence retention. Use before release, after touching compiler/DLP/server/web/eval paths, or when proving cross-agent migration parity.
---

# Verify agentport

Drive real `agentport` binaries, local daemon endpoints, built Web UI assets, and evidence report outputs in isolated out-of-repo sandboxes. This skill is written for cold reading: every path, command, route, and handle below comes directly from the repository source.

Feature coverage and per-module recipes live in [features/README.md](features/README.md). After product code changes, keep this skill and its feature map truthful with [verify-agentport-maintain](../verify-agentport-maintain/SKILL.md).

## Launch

Two runtime models exist in `agentport`:

1. **Short-lived CLI invocations** (`preflight`, `scan`, `ingest`, `init`, `sync`, `rollback`, `dlp-check`, `eval`, `report`):
   - Build all 7 workspace packages once from the repository root:
     ```bash
     pnpm build
     ```
   - Drive the compiled entrypoint `node packages/cli/dist/bin.js <subcommand> ...` inside an isolated out-of-repo temporary directory (`os.tmpdir()`), passing explicit `--workspace`, `--home`, `--snapshot-dir`, or `--runs-dir` flags so host `~/.claude`, `~/.codex`, `~/.gemini`, and `~/.agentport` are never mutated.

2. **Long-lived local Daemon & Web UI** (`agentport ui`):
   - Launch an isolated loopback instance on an ephemeral OS-assigned port (`--port 0`) without opening a desktop browser or sharing user state:
     ```bash
     node packages/cli/dist/bin.js ui --port 0 --no-open --runs-dir <temp-runs> --home <temp-home> --workspace <temp-workspace>
     ```
   - **Readiness criteria** (process listening alone is NOT readiness):
     1. Stdout prints the one-time bootstrap URL matching `http://127.0.0.1:<port>/auth/exchange?token=<64-hex>`.
     2. `GET /auth/exchange?token=<hex>` with `Host: 127.0.0.1:<port>` returns `302` with `Location: /`, `Referrer-Policy: no-referrer`, and `Set-Cookie: agentport_session=...; HttpOnly; SameSite=Strict`.
     3. With that session cookie, `GET /api/health` returns HTTP `200` with `{"ok": true, "dbReady": true, ...}`.
     4. `GET /` returns HTTP `200` containing `<div id="root">` and NOT the fallback string `Web UI dist not built yet`, and referenced `/assets/*.js` + `/assets/*.css` bundles return HTTP `200`.
   - **Isolation**: Multiple `agentport ui` instances can run side-by-side when each binds `--port 0` and uses distinct `--runs-dir` and `--home` directories. Never drive or kill an unrelated user daemon on default port `4318`.
   - **Teardown**: Terminate only the exact child PID launched for the verification run, then verify TCP connect to `127.0.0.1:<port>` is refused.

## Doctor

Before driving any feature (and after any unexpected failure), run the read-only doctor script:

```bash
node .agents/skills/verify-agentport/scripts/doctor.mjs
node .agents/skills/verify-agentport/scripts/doctor.mjs --json
```

Doctor checks without mutating disk state:
- Node.js `>=20.0.0` and `pnpm` availability.
- Build artifact completeness across all 7 workspace packages (`core`, `adapters`, `ingestor`, `eval`, `server`, `cli`, `web` including `packages/web/dist/index.html` and JS/CSS assets).
- `node packages/cli/dist/bin.js --version` executability.
- `node packages/cli/dist/bin.js preflight --json` availability and authentication state for `claude-code`, `codex-cli`, `antigravity` (`agy`), and legacy `gemini-cli` (with host home paths redacted to `~`).
- Starter pack integrity (`starter-packs/l1-habits-template/cap.yaml` and all 5 `starter-packs/eval-benchmark/*/case.yaml` fixtures) and read-only status of `~/.agentport/eval-runs`.

Exit code `0` means local CLI, Daemon, Web UI, DLP, and dry-run eval surfaces are ready to drive. Missing or unauthenticated external AI CLIs (for example expired Claude OAuth) appear in `warnings` and bound live headless eval reachability without falsely blocking offline surfaces.

## Drive

Use real CLI binaries, real HTTP endpoints (`packages/core/src/api-types.ts` `API_ROUTES`), and stable UI semantics (`packages/web/src/`):

- **CLI & DLP workflow** (isolated temp sandbox):
  - `init --dir <tmp>/profile --name <name> --json`
  - `scan --workspace <tmp>/ws --home <tmp>/home --json`
  - `dlp-check <path> --json` (positive clean pass = exit `0`; negative synthetic secret = exit `2`)
  - `sync --profile <tmp>/profile --targets claude,codex,antigravity --workspace <tmp>/ws --home <tmp>/home --dry-run --json`
  - `sync ... --snapshot-dir <tmp>/snapshots --apply --json`
  - `rollback --snapshot <id> --snapshot-dir <tmp>/snapshots --json`
  - `ingest --home <tmp>/home [--workspace <repo>] --json`
- **Hardened Local Daemon HTTP API** (`127.0.0.1:<port>`):
  - Negative security probes (must return `403` + `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, strict CSP): missing cookie on `/api/health`, forged `Host: evil.example:<port>`, cross-origin `Origin: https://evil.example`, `Sec-Fetch-Site: cross-site`, and token replay on `/auth/exchange`.
  - Authenticated read-only endpoints: `GET /api/health`, `GET /api/preflight`, `POST /api/scan`, `GET /api/eval/cases`, `GET /api/eval/runs`, `GET /api/events` (SSE), plus `GET /` and `/assets/*`.
- **5-View Web UI Workbench** (when driving in a live browser after opening the one-time `/auth/exchange?token=...` URL):
  - Left navigation landmark: `nav[aria-label="工作台视图"]` with 5 view buttons identified by visible label text: `资产扫描` (`scan`), `习惯萃取` (`ingest`), `跨端同步` (`sync`), `效果评测` (`eval`), `轨迹诊断` (`trace`).
  - Top bar controls (`packages/web/src/components/layout/TopBar.tsx`): SSE badge (`SSE 实时` / `离线预览`), `CLI ...` preflight popover trigger (with `重新探测`), data-source toggle buttons (`本机` / `演示`), Command Palette trigger (`Ctrl+K` / `Cmd+K`, dialog label `AgentPort 全局命令面板`), and theme toggle button (`button[aria-label="切换主题"]`).
  - Per-view primary actions and stable placeholders are documented in each feature file under `features/`.
- **Cross-Agent Eval Runner & HTML Evidence Report**:
  - Safe pipeline check: `eval --suite smoke --case-ids eval-08-anti-ai-slop-fidelity --targets codex,antigravity --repeats 1 --dry-run-mock --runs-dir <tmp>/runs --json`
  - Live parity check (opt-in, requires authenticated CLI from `doctor.mjs`): drop `--dry-run-mock`; observe out-of-repo sandbox creation, L1–L4 assertions, and `~/.agentport/eval-runs/` persistence.
  - Self-contained HTML evidence report: `report --run <run.json> --out <out.html> [--meta <meta.json>] --json`

## Evidence

Unit tests passing (`pnpm test`) do NOT substitute for end-to-end verification of real user paths. Every verification run must capture evidence that directly reflects the original cross-agent migration parity goal:

1. **Action + Terminal State**: Record the exact command/request executed, exit code / HTTP status, and parsed terminal output (`ok`, `snapshotId`, `verifiedBytes`, `caseIds`, `cellCount`, `htmlBytes`).
2. **Side-Effect Proof**:
   - Read-only commands (`scan`, `ingest`, `sync --dry-run`, `doctor.mjs`) must be proven via before/after directory tree & SHA-256 comparison to leave zero filesystem mutations — never trust a `--dry-run` flag by name alone.
   - Mutating commands (`sync --apply`, `rollback`) must prove both intended writes and preservation of untracked personal files, followed by byte-for-byte restoration on rollback.
   - Fail-closed DLP (`dlp-check`) must prove BOTH clean pass (exit `0`) AND synthetic secret blocking (non-zero exit `2`) without storing literal secrets in repository source.
   - Daemon security must prove 403 rejection on invalid Host / Origin / Sec-Fetch-Site / missing cookie / replayed token.
3. **Unverified Boundaries**: Explicitly record what the run did NOT prove (for example: dry-run mock vs live external AI CLIs, unauthenticated Claude OAuth, HTTP asset check vs interactive browser rendering, synthetic home vs real user configs).
4. **Evidence Location & Privacy**: Write structured JSON evidence to a caller-supplied `--evidence-dir <dir>` outside the repository. Redact host home paths and never persist raw bootstrap tokens, session cookies, or private credentials in evidence files.
5. **Before/After Demo Videos**: When reviewers need visual walkthroughs or side-by-side before/after UI comparisons of `agentport ui`, follow [references/before-after-video.md](references/before-after-video.md). Video recordings are **review artifacts only** — logic correctness, security enforcement, and cross-agent parity must always be proven by the executable scripts and `agentport eval` / `agentport report`.

## Cleanup

- **Never kill processes by name** (never `taskkill /IM node.exe` or `pkill node`). Track and terminate ONLY the exact child PID spawned by the verification script (`taskkill /PID <pid> /T /F` on Windows; `SIGTERM` with `SIGKILL` fallback on POSIX).
- After terminating a daemon child, actively probe `127.0.0.1:<port>` to confirm the port is released before exiting.
- Remove every temporary sandbox, fake home, temp `--runs-dir`, and temp `--snapshot-dir` created during the run.
- **Never delete `--evidence-dir` during cleanup.** Every verification driver must re-read and parse its saved evidence JSON after cleanup completes to prove cleanup did not destroy the proof.

## Helpers

All four helper scripts live under `.agents/skills/verify-agentport/scripts/`, use zero external dependencies (Node.js built-ins only), and work on Windows, macOS, and Linux:

| Script | Purpose | Exact Invocation |
| :--- | :--- | :--- |
| `doctor.mjs` | Read-only environment, 7-package `dist/`, CLI `bin.js`, `preflight --json`, and starter-pack readiness probe | `node .agents/skills/verify-agentport/scripts/doctor.mjs [--json]` |
| `check-featuremap.mjs` | Verifies `features/README.md` coverage table 1:1 parity with `features/*.md`, 4 required headings, `Last verified` fields, referenced source paths, and UTF-8 no-BOM `SKILL.md` frontmatter | `node .agents/skills/verify-agentport/scripts/check-featuremap.mjs [--json]` |
| `verify-cli-and-dlp.mjs` | Runs out-of-repo `init` -> `scan` -> `dlp-check` (pass + block) -> `sync --dry-run` (0 side effects) -> `sync --apply` (writes + personal file intact) -> `rollback` (byte-for-byte) -> `ingest` -> cleanup + evidence retention check | `node .agents/skills/verify-agentport/scripts/verify-cli-and-dlp.mjs --evidence-dir <dir> [--json]` |
| `verify-daemon-and-ui.mjs` | Spawns isolated `agentport ui --port 0 --no-open`, runs 403 security probes, `/auth/exchange` + anti-replay, all read-only APIs, `/` HTML + `/assets/*`, `agentport report` zero-CDN HTML check, kills owned PID, verifies port release + cleanup + evidence retention | `node .agents/skills/verify-agentport/scripts/verify-daemon-and-ui.mjs --evidence-dir <dir> [--json]` |
