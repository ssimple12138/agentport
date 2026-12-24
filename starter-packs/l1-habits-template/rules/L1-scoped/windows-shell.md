---
title: Windows PowerShell 5.1 & UTF-8 BOM Rules
description: Scoped rules loaded when editing Windows scripts or Chinese UTF-8 documentation.
paths:
  - "**/*.ps1"
  - "**/*.md"
  - "scripts/**"
---

# Windows PowerShell 5.1 & Encoding Guardrails

1. **No POSIX Chaining in PowerShell 5.1**
   - Windows PowerShell 5.1 does not support `&&` or `||` pipeline operators. Always separate statements with `;` (or newlines) and check `$LASTEXITCODE` or `$?`.
   - Never assume POSIX flags (`head -n`, `tail -n`, `rm -rf`, `grep`); use PowerShell cmdlets or portable Node.js scripts.

2. **Chinese UTF-8 & BOM Safety**
   - Windows PowerShell 5.1 `Get-Content` / `Set-Content` defaults to legacy ANSI/GBK code pages, silently corrupting Chinese UTF-8 files.
   - Always use `[System.IO.File]::ReadAllText($path, [System.Text.UTF8Encoding]::new($true))` and `[System.IO.File]::WriteAllText($path, $text, [System.Text.UTF8Encoding]::new($true))` (or Node.js `fs.writeFileSync` with explicit `0xEF 0xBB 0xBF` BOM prefix when the original file uses UTF-8 BOM).
   - After modifying any Chinese Markdown file, inspect the leading 3 bytes and verify key Chinese sentinel strings decode cleanly without replacement characters (`\uFFFD`).
