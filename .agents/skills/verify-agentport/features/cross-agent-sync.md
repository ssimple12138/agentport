# 跨端编译、显式降级与回滚

## Sub-features

- CAP 脚手架初始化（`agentport init`）：生成标准 `cap.yaml`、`rules/L0-core.md`、`rules/L1-scoped/windows-shell.md`、`rules/anti-patterns.yaml`、`skills/verify-diff/SKILL.md` 及辅助脚本、`hooks/hooks.yaml`、`subagents/reviewer.yaml`、`mcp/servers.yaml`。
- 四端显式降级编译（`agentport sync --dry-run` / `POST /api/sync/preview`）：将同一份 CAP IR 编译为 Claude Code（`CLAUDE.md`、`.claude/settings.json`、`.claude/skills/`）、Codex CLI（`AGENTS.md`、`.codex/rules/`、`.codex/config.toml`）、Antigravity（`AGENTS.md`、`.agents/skills/`、`.agents/hooks.json` + `agy-hook-wrapper.mjs`）及 Legacy Gemini CLI 产物，并输出 `Native` / `Adapted` / `Emulated` / `Unsupported` 显式降级矩阵与统一 Diff。
- Manifest 协调写入与快照回滚（`agentport sync --apply`、`agentport rollback` / `POST /api/sync/apply`、`POST /api/sync/rollback`）：写入前先在 `--snapshot-dir` 创建字节级快照；仅追踪并清理受管产物，绝不覆盖或删除未登记的个人技能文件或用户手动改过的退役文件；`rollback` 校验字节级还原并返回 `verifiedBytes: true`。

源码入口：`packages/cli/src/init.ts`、`packages/cli/src/sync.ts`、`packages/core/src/manifest.ts`、`packages/core/src/schema.ts`、`packages/core/src/loader.ts`、`packages/adapters/src/claude-code.ts`、`packages/adapters/src/codex-cli.ts`、`packages/adapters/src/antigravity.ts`、`packages/adapters/src/gemini-cli.ts`、`packages/adapters/src/agy-wrapper.ts`、`packages/server/src/sync-service.ts`、`packages/web/src/views/SyncView.tsx`。

## How to get to it (user POV)

- **CLI**：
  1. `node packages/cli/dist/bin.js init --dir <profileDir> --name <name>`
  2. `node packages/cli/dist/bin.js sync --profile <profileDir> --targets claude,codex,antigravity --workspace <ws> --dry-run`
  3. `node packages/cli/dist/bin.js sync --profile <profileDir> --targets claude,codex,antigravity --workspace <ws> --snapshot-dir <snaps> --apply`
  4. `node packages/cli/dist/bin.js rollback --snapshot <snapshotId> --snapshot-dir <snaps>`
- **Web UI**：在侧栏 `nav[aria-label="工作台视图"]` 点击「跨端同步」（`SyncView`），可交互浏览 CAP → 四端 ReactFlow 能力拓扑图、过滤显式降级条目、查看 Shiki/DiffViewer 预览、执行同步写入或在快照输入框（placeholder：`快照 ID`）触发回滚。

## Driving it with CLI

运行仓库内端到端隔离驱动脚本：

```bash
node .agents/skills/verify-agentport/scripts/verify-cli-and-dlp.mjs --evidence-dir <temp-evidence>
```

脚本按真实用户路径验证以下可观察终态与副作用：
1. `init --dir <tmp>/profile --json`：创建 `cap.yaml` 及全部 CAP 资产文件（退出码 `0`）。
2. 在 `<tmp>/workspace` 预置未登记个人文件 `.claude/skills/personal-untracked-note/SKILL.md` 并记录全目录树 SHA-256。
3. `sync ... --dry-run --json`：退出码 `0`、`mode: "dry-run"`、`diffs.length > 0`、`degradationMatrix.length > 0`，且**核对 `<tmp>/workspace` 文件树 SHA-256 100% 未变更（证明 0 副作用）**。
4. `sync ... --snapshot-dir <tmp>/snapshots --apply --json`：退出码 `0`、返回非空 `snapshotId`、`CLAUDE.md` 与 `AGENTS.md` 等目标产物真实写入，且个人未登记文件 SHA-256 字节级保持不变。
5. `rollback --snapshot <id> --snapshot-dir <tmp>/snapshots --json`：退出码 `0`、`verifiedBytes: true`，且 `<tmp>/workspace` 全目录树与 SHA-256 精确还原到 `sync --apply` 前基线。

## Gotchas

- **L1 公开配置强制先过 Fail-Closed DLP**：`cap.yaml` 中 `privacy_tier: L1-public` 在 `sync` 编译前会先跑 `scanDlp`；命中隐私或密钥时直接返回退出码 `2` 且 `blockedByDlp: true`，除非显式传 `--skip-dlp`（仅限本地私有调试）。
- **单目标与多目标的 Manifest 命名差异**：`packages/cli/src/sync.ts` 在单目标编译时使用 `.agentport-manifest.json`，多目标编译时按目标分别写入 `.agentport-manifest.<target>.json`；快照收集同时包含两者，因此回滚必须传对对应的 `--snapshot-dir`（默认 `~/.agentport/snapshots`）。
- **显式降级不是故障**：例如 `statusLine` 在 Codex/Antigravity/Gemini 上报红色 `Unsupported`，异步 `Stop` Hook 在非 Claude 端报黄色 `Emulated`，Windows 下 `PreToolUse` 自动扩展 `Bash|PowerShell` 并在 Antigravity 生成 fail-closed 包装器 `agy-hook-wrapper.mjs`——验证时应核对降级矩阵存在这些显式条目，而不是期待全绿 `Native`。
- **`json-merge` 文件不会在退役时被删除**：`packages/core/src/manifest.ts` 对 `kind === 'json-merge'`（如 `.claude/settings.json`）在退役清理时主动保留，避免误删用户自定义字段。

## Last verified

2026-12-25，Windows Node v24.20.0（基于 `52d11e0` + 验证体系工作区），仓库外隔离沙箱完整闭环实跑。

- 驱动入口：`verify-cli-and-dlp.mjs` 驱动 `init`、`sync --dry-run`、`sync --apply`、`rollback`（三主力端 `claude,codex,antigravity`）。
- 最远到达：`init` 生成 9 个 CAP 文件；`sync --dry-run` 产生多端 Diff 与降级矩阵且工作区 0 副作用；`sync --apply` 落盘三端编译产物并字节级保留未登记个人技能；`rollback` 以 `verifiedBytes: true` 将工作区 100% 字节级还原至基线。
- 未验证：Legacy `gemini` 目标编译落盘、退役技能自动删除与用户修改退役文件保留分支（由单测覆盖）、`POST /api/sync/*` 与 `SyncView` 拓扑图浏览器交互。
