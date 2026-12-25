#!/usr/bin/env node
'use strict';

/**
 * Deterministic PreToolUse safety hook for Windows PowerShell 5.1 & UTF-8 integrity.
 * - Blocks real `Set-Content` file writes (which default to ANSI/GBK on PS5.1 and corrupt UTF-8 / strip BOM).
 * - Blocks bare Bash `&&` and `||` command chaining in PowerShell 5.1 commands.
 * - Intelligently allows read-only diagnostic self-checks such as `.Contains('&&')`, `-match 'Set-Content'`,
 *   `Select-String -Pattern '&&'`, `[regex]::IsMatch(...)`, and JS/Python logical operators inside quoted strings.
 */

const fs = require('node:fs');

function extractCommandText(stdinData) {
  let commandText = stdinData;
  try {
    const parsed = JSON.parse(stdinData);
    const candidate =
      parsed?.tool_input?.command ||
      parsed?.toolCall?.args?.command ||
      parsed?.toolCall?.args?.CommandLine ||
      parsed?.command ||
      '';
    if (typeof candidate === 'string' && candidate.length > 0) {
      commandText = candidate;
    }
  } catch {
    // Raw text fallback
  }
  return commandText;
}

function unwrapOuterShellCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  const pwshMatch =
    /^(?:"[^"]*?(?:powershell|pwsh)(?:\.exe)?"|(?:powershell|pwsh)(?:\.exe)?)\s+(?:-[A-Za-z]+(?:\s+(?!-Command\b)[^\s'"]+)?\s+)*-Command\s+(['"])([\s\S]*)\1\s*$/i.exec(
      trimmed,
    );
  if (pwshMatch && pwshMatch[2]) {
    return pwshMatch[2];
  }
  const shMatch =
    /^(?:"[^"]*?(?:bash|sh|cmd)(?:\.exe)?"|(?:bash|sh|cmd)(?:\.exe)?)\s+(?:\/[a-z]\s+|-l\s+)*(?:-c|\/c)\s+(['"])([\s\S]*)\1\s*$/i.exec(
      trimmed,
    );
  if (shMatch && shMatch[2]) {
    return shMatch[2];
  }
  return trimmed;
}

function stripPowerShellComments(script) {
  return script
    .split(/\r?\n/)
    .map((line) => (/^\s*#/.test(line) ? '' : line))
    .join('\n');
}

function stripHereStringsAndQuotedLiterals(script) {
  // Remove PowerShell here-strings first so embedded quotes/operators inside text blobs do not confuse lexer
  let cleaned = script
    .replace(/@'\r?\n[\s\S]*?\r?\n'@/g, "''")
    .replace(/@"\r?\n[\s\S]*?\r?\n"@/g, '""');

  // Remove diagnostic search commands (Select-String / rg / grep) up to command separator
  cleaned = cleaned.replace(
    /\b(?:Select-String|rg|grep)\b(?:[^\r\n;|&'"]|'(?:''|[^'])*'|"(?:\\.|`.|[^"\\`])*")*/gi,
    'DIAG_SEARCH',
  );

  // Strip quoted string literals while respecting PS single-quote doubling (''), PS backtick (`"), and backslash escapes
  let out = '';
  let i = 0;
  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < cleaned.length) {
        const cur = cleaned[i];
        if (quote === '"' && (cur === '\\' || cur === '`') && i + 1 < cleaned.length) {
          i += 2;
          continue;
        }
        if (cur === quote) {
          if (quote === "'" && cleaned[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += quote;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function inspectCommand(rawCommand) {
  const unwrapped = unwrapOuterShellCommand(rawCommand);
  const withoutComments = stripPowerShellComments(unwrapped);
  const codeOnly = stripHereStringsAndQuotedLiterals(withoutComments);

  if (/\bSet-Content\b/i.test(codeOnly)) {
    return {
      blocked: true,
      reason: 'set-content',
      message:
        'Blocked by safety hook (Windows PS5.1 UTF-8 Guard): Do not use `Set-Content` to write files on Windows PowerShell 5.1 (defaults to legacy ANSI/GBK and corrupts UTF-8 or strips BOM). Use `[System.IO.File]::WriteAllText($path, $text, [System.Text.UTF8Encoding]::new($true))` (or `$false` without BOM), or Node.js `fs.writeFileSync`. Read `.agents/skills/windows-encoding-guard/SKILL.md` for exact UTF-8 BOM guidelines.\n',
    };
  }

  if (/(?:&&|\|\|)/.test(codeOnly)) {
    return {
      blocked: true,
      reason: 'ps51-chaining',
      message:
        'Blocked by safety hook (Windows PS5.1 Syntax Guard): Do not use Bash `&&` or `||` command chaining in Windows PowerShell 5.1. Separate commands with `;` or newlines and check `$LASTEXITCODE` or `$?` explicitly.\n',
    };
  }

  return { blocked: false };
}

if (require.main === module) {
  let stdinData = '';
  try {
    stdinData = fs.readFileSync(0, 'utf8');
  } catch {
    stdinData = '';
  }

  const commandText = extractCommandText(stdinData);
  const verdict = inspectCommand(commandText);
  if (verdict.blocked) {
    process.stderr.write(verdict.message);
    process.exit(2);
  }
  process.exit(0);
}

module.exports = {
  extractCommandText,
  inspectCommand,
  stripHereStringsAndQuotedLiterals,
  unwrapOuterShellCommand,
};
