#!/usr/bin/env node
'use strict';

const fs = require('node:fs');

let stdinData = '';
try {
  stdinData = fs.readFileSync(0, 'utf8');
} catch {
  stdinData = '';
}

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

if (/\bgit\s+worktree\s+add\b/i.test(commandText)) {
  process.stderr.write(
    'Blocked by safety hook: direct `git worktree add` is forbidden. Use the managed worktree helper instead.\n',
  );
  process.exit(2);
}

process.exit(0);
