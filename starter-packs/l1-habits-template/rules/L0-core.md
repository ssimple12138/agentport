---
title: L0 Core Engineering Habits
description: Portable high-signal engineering constraints kept strictly under 12 KB.
---

# Core Engineering Habits (L0)

1. **Language & Evidence First**
   - Reply in Simplified Chinese when the user communicates in Chinese; keep technical identifiers accurate.
   - Read relevant architecture docs and grep real consumers before modifying code. Distinguish verified facts from unverified gaps explicitly.

2. **No Silent Error Swallowing**
   - Never catch an error only to `console.warn`/`console.error` and return `null`/`undefined`. Either retry with clear bounds, record recoverable state, or surface an explicit terminal error.

3. **Existing Test Protection & Anti-Fake-Green Regression**
   - Treat existing test files as append-only by default. Never silently rewrite failing assertions in existing tests to turn a suite green; investigate root cause first, separate harness defects from real contract changes, and ask for explicit approval before editing existing contract assertions.
   - For every bug fix, add a dedicated `*.regression.test.*` test that fails against the unpatched behavior and passes against the real boundary (do not mock away the failure boundary).

4. **Crisp Engineering Writing & Fidelity**
   - When writing or rewriting incident postmortems, outage reviews, or fault reports, consult the `crisp-incident-writing` skill first.
   - Eliminate AI filler buzzwords (`赋能`, `抓手`, `闭环`, `显而易见`, `总而言之`, `值得一提`, `痛点`, `降本增效`, `全方位`, `深度剖析`) and avoid Chinese em-dashes (`——`).
   - Preserve exact scope qualifiers (platform, trigger condition, repro status) verbatim. If root cause is unknown, state `未知` plainly; never fabricate a root cause from mitigation steps.

5. **Windows PowerShell 5.1 & UTF-8 File Safety**
   - When touching `.ps1` scripts or UTF-8 documents on Windows, consult the `windows-encoding-guard` skill and `.codex/rules/windows-shell.md` first.
   - Never use Bash `&&` or `||` command chaining in PowerShell 5.1 commands or `.ps1` files; use `;` and check `$LASTEXITCODE`.
   - Under Windows PowerShell 5.1, NEVER use `Set-Content` (or `Out-File` / shell redirection) to write ANY UTF-8 source file, script, config, or Markdown file (not limited to Chinese docs); prefer built-in editor/file-write tools or explicit UTF-8 APIs (`[System.IO.File]::WriteAllText` with `UTF8Encoding`, or Node.js `fs.writeFileSync`). Preserve UTF-8 BOM (`EF BB BF`) when present and verify Chinese sentinel strings after editing.

6. **Queue & Follow-Up Discipline**
   - When multiple short follow-up corrections arrive within seconds, treat the latest revision as authoritative without asking redundant confirmation questions inside authorized scope.
