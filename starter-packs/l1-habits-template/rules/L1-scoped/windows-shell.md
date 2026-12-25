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

2. **UTF-8 File Write & BOM Safety (All Source/Script/Markdown Files)**
   - Under Windows PowerShell 5.1, NEVER use `Set-Content` (or `Out-File` / shell redirection) to write ANY UTF-8 source code, script, config, or Markdown file (not just Chinese documents). PS5.1 `Get-Content` / `Set-Content` defaults to legacy ANSI/GBK code pages, silently corrupting UTF-8 content and violating file-write guardrails.
   - Always prefer built-in edit/write tools, or explicit UTF-8 APIs: `[System.IO.File]::ReadAllText($path, [System.Text.UTF8Encoding]::new($false))` / `[System.IO.File]::WriteAllText($path, $text, [System.Text.UTF8Encoding]::new($false))` for UTF-8 without BOM, and `[System.Text.UTF8Encoding]::new($true)` (or Node.js `fs.writeFileSync` with explicit `0xEF 0xBB 0xBF` BOM prefix) whenever preserving UTF-8 BOM on Chinese Markdown or `.ps1` scripts.
   - After modifying any Chinese Markdown file, inspect the leading 3 bytes and verify key Chinese sentinel strings decode cleanly without replacement characters (`\uFFFD`).
