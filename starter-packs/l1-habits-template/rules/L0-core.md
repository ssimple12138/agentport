---
title: L0 Core Engineering Habits
description: Portable high-signal engineering constraints kept strictly under 12 KB, with clean L2 skill routing pointers.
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

4. **Windows PowerShell 5.1 Hard Safety**
   - Never use PowerShell `Set-Content` (or `Out-File` / shell redirection) to write UTF-8 source, script, config, or Markdown files; use explicit UTF-8 APIs (`[System.IO.File]::WriteAllText`) or Node `fs.writeFileSync`. Never use Bash `&&` or `||` command chaining in PowerShell 5.1.

5. **On-Demand Skills (Mandatory Read Before Acting)**
   - **Incident Postmortems / Outage Reviews / Fault Reports**: Before drafting or rewriting any incident review or fault report, you MUST first read `crisp-incident-writing/SKILL.md` (under `.agents/skills/` or `.claude/skills/`) and follow its checklist strictly.
   - **Windows `.ps1` Scripts & Chinese UTF-8 Documents**: Before editing any PowerShell `.ps1` script or Chinese UTF-8/BOM document (`.md`, `.json`, `.yaml`), you MUST first read `windows-encoding-guard/SKILL.md` (under `.agents/skills/` or `.claude/skills/`) for exact UTF-8 BOM APIs and verification steps.
   - **Single-File Offline HTML Acceptance & Decision Reports**: Before creating or updating a reviewer-facing HTML verification/decision report, you MUST first read `readable-decision-html/SKILL.md` (under `.agents/skills/` or `.claude/skills/`) and follow its layout, visual comparison, `<dialog>` zoom, and unverified-boundary checklist.
   - **Multi-Question Triage & Autonomous Execution**: When handling mixed factual/reversible/cross-team/approval questions or producing a `decisions.tsv` handoff, you MUST first read `tiered-autonomous-decisions/SKILL.md` (under `.agents/skills/` or `.claude/skills/`) and follow its L1-L4 triage order and handoff format.

6. **Queue & Follow-Up Discipline**
   - When multiple short follow-up corrections arrive within seconds, treat the latest revision as authoritative without asking redundant confirmation questions inside authorized scope.
