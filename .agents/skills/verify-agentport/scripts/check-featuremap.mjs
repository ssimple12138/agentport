#!/usr/bin/env node
/**
 * Validates the verify-agentport feature map index, required section structure,
 * Last verified evidence lines, referenced repository source paths, and SKILL.md encoding.
 *
 * Usage:
 *   node .agents/skills/verify-agentport/scripts/check-featuremap.mjs [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(SCRIPT_DIR, '..');
const FEATURES_DIR = path.join(SKILL_DIR, 'features');
const REPO_ROOT = path.resolve(SKILL_DIR, '..', '..', '..');
const WANT_JSON = process.argv.includes('--json');

const REQUIRED_SECTIONS = [
  { label: '## Sub-features', pattern: /^## Sub-features\s*$/m },
  {
    label: '## How to get to it (user POV)',
    pattern: /^## How to get to it \(user POV\)\s*$/m,
  },
  {
    label: '## Driving it with <harness>',
    pattern: /^## Driving it with (?!<harness>)\S.+$/m,
  },
  { label: '## Gotchas', pattern: /^## Gotchas\s*$/m },
];

const LAST_VERIFIED_FIELDS = ['驱动入口', '最远到达', '未验证'];

function checkSkillFrontmatterUtf8NoBom(relPath, problems) {
  const abs = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(abs)) {
    problems.push(`${relPath}: file not found`);
    return;
  }
  const buf = fs.readFileSync(abs);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    problems.push(`${relPath}: must be UTF-8 without BOM (found EF BB BF)`);
    return;
  }
  const text = buf.toString('utf8');
  if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) {
    problems.push(`${relPath}: YAML frontmatter must start at byte 0 with "---"`);
  }
  if (!/^name:\s*\S+/m.test(text) || !/^description:\s*\S+/m.test(text)) {
    problems.push(`${relPath}: YAML frontmatter must include name and description`);
  }
}

function main() {
  const problems = [];

  // 1. Validate both SKILL.md files for UTF-8 no-BOM & frontmatter
  checkSkillFrontmatterUtf8NoBom('.agents/skills/verify-agentport/SKILL.md', problems);
  checkSkillFrontmatterUtf8NoBom('.agents/skills/verify-agentport-maintain/SKILL.md', problems);

  // 2. Discover feature markdown files
  if (!fs.existsSync(FEATURES_DIR)) {
    problems.push('features/: directory missing');
  }
  const indexPath = path.join(FEATURES_DIR, 'README.md');
  if (!fs.existsSync(indexPath)) {
    problems.push('features/README.md: missing');
  }

  const featureFiles = fs.existsSync(FEATURES_DIR)
    ? fs
        .readdirSync(FEATURES_DIR, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.md') && e.name !== 'README.md')
        .map((e) => e.name)
        .sort()
    : [];
  const fileSet = new Set(featureFiles);
  const indexed = new Set();
  const verifiedFiles = new Set();

  // 3. Parse coverage table in features/README.md
  if (fs.existsSync(indexPath)) {
    const lines = fs.readFileSync(indexPath, 'utf8').split(/\r?\n/);
    const headerIdx = lines.findIndex((line) =>
      /^\|\s*模块\s*\|\s*文件\s*\|/.test(line),
    );
    if (headerIdx === -1 || !/^\|\s*:?-{3,}/.test(lines[headerIdx + 1] ?? '')) {
      problems.push('features/README.md: missing coverage table header starting with "| 模块 | 文件 |"');
    } else {
      for (let i = headerIdx + 2; i < lines.length && lines[i]?.startsWith('|'); i += 1) {
        const cols = lines[i].split('|').map((c) => c.trim());
        const fileCell = cols[2] ?? '';
        const statusCell = cols[5] ?? '';
        if (fileCell === '—') continue;
        const linkMatch = fileCell.match(/^\[[^\]]+\]\((?:\.\/)?([\w-]+\.md)\)$/);
        if (!linkMatch) {
          problems.push(`features/README.md:${i + 1}: invalid feature file link "${fileCell}"`);
          continue;
        }
        const fileName = linkMatch[1];
        if (indexed.has(fileName)) {
          problems.push(`features/README.md:${i + 1}: duplicate index entry "${fileName}"`);
        }
        if (!fileSet.has(fileName)) {
          problems.push(`features/README.md:${i + 1}: referenced feature file does not exist "${fileName}"`);
        }
        indexed.add(fileName);
        if (/已实跑|部分实跑|已检视/.test(statusCell)) {
          verifiedFiles.add(fileName);
        }
      }
    }
  }

  for (const file of featureFiles) {
    if (!indexed.has(file)) {
      problems.push(`features/README.md: unindexed feature file "${file}"`);
    }
  }

  // 4. Validate every feature file structure, ordering, Last verified, and referenced repo paths
  const checkedPaths = new Set();
  for (const file of featureFiles) {
    const abs = path.join(FEATURES_DIR, file);
    const content = fs.readFileSync(abs, 'utf8');

    const indices = [];
    for (const sec of REQUIRED_SECTIONS) {
      const m = sec.pattern.exec(content);
      if (!m) {
        problems.push(`features/${file}: missing required heading "${sec.label}"`);
      } else {
        indices.push({ label: sec.label, index: m.index });
      }
    }
    if (indices.length === REQUIRED_SECTIONS.length) {
      for (let i = 1; i < indices.length; i += 1) {
        if (indices[i].index < indices[i - 1].index) {
          problems.push(
            `features/${file}: heading "${indices[i].label}" appears out of order before "${indices[i - 1].label}"`,
          );
        }
      }
    }

    if (verifiedFiles.has(file)) {
      const lastVerified = content.split(/^## Last verified\s*$/m)[1]?.split(/^## /m)[0] ?? '';
      if (!lastVerified.trim()) {
        problems.push(`features/${file}: marked verified in README.md but missing "## Last verified" section`);
      } else {
        for (const field of LAST_VERIFIED_FIELDS) {
          if (!new RegExp(`^- ${field}：\\S`, 'm').test(lastVerified)) {
            problems.push(`features/${file}: "## Last verified" missing "- ${field}：" line`);
          }
        }
      }
    }

    // Verify backtick-quoted repo paths exist on disk
    const repoPathRe = /`((?:packages|starter-packs|\.agents\/skills\/verify-agentport(?:|-maintain))\/[\w./-]+\.(?:ts|tsx|js|mjs|cjs|json|yaml|yml|md))`/g;
    for (const match of content.matchAll(repoPathRe)) {
      const rel = match[1];
      if (rel.includes('*')) continue;
      checkedPaths.add(rel);
      const target = path.join(REPO_ROOT, rel);
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        problems.push(`features/${file}: referenced repo file does not exist "${rel}"`);
      }
    }
  }

  const result = {
    ok: problems.length === 0,
    featureCount: featureFiles.length,
    indexedCount: indexed.size,
    verifiedCount: verifiedFiles.size,
    checkedRepoPaths: checkedPaths.size,
    features: featureFiles,
    problems,
  };

  if (WANT_JSON) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (problems.length > 0) {
    process.stderr.write(`[check-featuremap] FAILED (${problems.length} issue(s)):\n`);
    for (const p of problems) process.stderr.write(`  - ${p}\n`);
  } else {
    process.stdout.write(
      `[check-featuremap] OK: ${result.featureCount} feature files aligned with features/README.md, 4 required headings valid, ${result.checkedRepoPaths} repo source path(s) verified.\n`,
    );
  }

  if (!result.ok) {
    process.exitCode = 1;
  }
}

main();
