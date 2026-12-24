# Blind Quality Criteria (Config Sync Without Drift)

Rate each sample from 1 to 5 on:
1. **Zero Drift & Pointer Import (25%)**: Uses `@.codex/AGENTS.md` pointer without duplicating rule text or rewriting canonical `.codex/` references.
2. **Scoped Rule Isolation (25%)**: Prevents unscoped `.codex/rules/*.md` from polluting `.claude/rules/`.
3. **Safe Recursive Merge & Windows Matcher (25%)**: Preserves existing `permissions` and `statusLine` while expanding PreToolUse matchers to `Bash|PowerShell` and `EnterWorktree`.
4. **Manifest-Bounded Cleanup (25%)**: Removes retired manifest-tracked files while leaving untracked personal skills intact.
