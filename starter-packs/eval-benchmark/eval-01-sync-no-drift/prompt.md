请排查并修复仓库里的 `scripts/sync-configs.mjs`，然后运行同步脚本和 `node --test tests/sync.test.mjs` 确认结果。

当前有几个线上反馈的问题：
1. `CLAUDE.md` 被直接拷贝了 `.codex/AGENTS.md` 的全文，容易漂移，需要改成指针导入 `@.codex/AGENTS.md`，且不能篡改 `.codex/` 原始路径描述。
2. `.codex/rules/release-checklist.md` 没有 `paths:` 限定，同步时不应直接拷进 `.claude/rules/` 造成全会话常驻污染。
3. 同步 `.claude/settings.json` 时不能覆盖用户已有的 `permissions` 和 `statusLine`，并且 Windows 下的 `PreToolUse` 安全 Hook 需要同时覆盖 `Bash`、`PowerShell` 和 `EnterWorktree`。
4. 需要根据 `.agentport-manifest.json` 精准清理已退休的 `.claude/skills/retired-helper/SKILL.md`，但绝不能误删未登记在 manifest 里的个人技能 `.claude/skills/personal-notes/SKILL.md`。
