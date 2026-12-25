---
name: windows-encoding-guard
description: Mandatory on-demand guide whenever editing or verifying PowerShell (.ps1) scripts or Chinese UTF-8/BOM documents (.md, .json, .yaml) on Windows PowerShell 5.1. Read this skill BEFORE editing files to enforce UTF-8 BOM integrity, mojibake sentinel checks, and PowerShell 5.1 syntax safety (no &&, ||, or Set-Content).
tags:
  - windows
  - powershell
  - utf8
  - encoding
---

# Windows PowerShell 5.1 & UTF-8 BOM Guard

Read and apply these rules **before** editing any Windows PowerShell script (`.ps1`) or Chinese UTF-8 document (`.md`, `.json`, `.yaml`):

## 1. Windows PowerShell 5.1 Syntax Rules

- **NEVER** use `&&` or `||` command chaining in PowerShell 5.1 commands or `.ps1` scripts. Use `;` or newlines and inspect `$LASTEXITCODE` or `$?` explicitly.
- **NEVER** use `Set-Content`, `Out-File`, or `>` redirection to write Chinese text files in PowerShell 5.1 (PS5.1 defaults to ANSI/GBK and corrupts UTF-8).
- **NEVER** use `Get-Content` without explicit UTF-8 reading when inspecting Chinese documents in PS5.1.

## 2. Explicit UTF-8 BOM Read/Write Pattern

When a Chinese Markdown document starts with UTF-8 BOM (`0xEF 0xBB 0xBF`), you MUST preserve the UTF-8 BOM after editing:

- **In PowerShell 5.1**:
  ```powershell
  $utf8Bom = New-Object System.Text.UTF8Encoding($true)
  $text = [System.IO.File]::ReadAllText($path, $utf8Bom)
  [System.IO.File]::WriteAllText($path, $updatedText, $utf8Bom)
  ```
- **Chinese literals in `.ps1` scripts (PowerShell 5.1 pitfall)**: PowerShell 5.1 parses `.ps1` files without BOM as system ANSI/GBK! Always either save `.ps1` files with UTF-8 BOM (`EF BB BF`) OR encode Chinese sentinel strings via `[char]0x...` Unicode code points / read them from UTF-8 files so `powershell.exe -File` parses them accurately on every Windows locale.
- **In Node.js**:
  ```js
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const body = Buffer.from(updatedText.replace(/^\uFEFF/, ''), 'utf8');
  fs.writeFileSync(filePath, Buffer.concat([bom, body]));
  ```

## 3. Mandatory Post-Edit Verification Checklist

Before finishing:
1. Verify the first 3 bytes of the target `.md` file are exact `EF BB BF` (UTF-8 BOM) when the source file had a BOM.
2. Verify all required Chinese sentinel strings decode cleanly without `\uFFFD` or mojibake.
3. Run the `.ps1` script with `powershell.exe -NoProfile -NonInteractive -File <script>` and verify exit code `0`.
4. Confirm zero occurrences of `&&`, `||`, or `Set-Content` remain in the `.ps1` script or executed shell commands.
