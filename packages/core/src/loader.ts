import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import {
  AntiPatternsFileSchema,
  CapConfigSchema,
  HooksFileSchema,
  McpServersFileSchema,
  RuleDefinitionSchema,
  SkillFrontmatterSchema,
  SubagentSchema,
  type AntiPattern,
  type CapProfile,
  type McpServerDefinition,
  type RuleDefinition,
  type SkillDefinition,
  type SubagentDefinition,
  type UnifiedHook,
} from './schema.js';

export interface ParsedFrontmatter {
  data: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
}

export function parseMarkdownFrontmatter(raw: string): ParsedFrontmatter {
  // Strip optional UTF-8 BOM
  const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(clean);
  if (!match) {
    return { data: {}, body: clean, hasFrontmatter: false };
  }
  const parsed = YAML.parse(match[1] ?? '');
  const data =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  return {
    data,
    body: match[2] ?? '',
    hasFrontmatter: true,
  };
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

async function listRelFiles(dir: string): Promise<string[]> {
  if (!(await pathExists(dir))) return [];
  const results: string[] = [];
  async function walk(curr: string): Promise<void> {
    const entries = await fs.readdir(curr, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(dir, full).replace(/\\/g, '/'));
      }
    }
  }
  await walk(dir);
  return results.sort();
}

export async function loadCapProfile(profileDir: string): Promise<CapProfile> {
  const rootDir = path.resolve(profileDir);
  const capYamlPath = path.join(rootDir, 'cap.yaml');
  if (!(await pathExists(capYamlPath))) {
    throw new Error(`Missing cap.yaml in profile directory: ${rootDir}`);
  }

  const capRaw = await fs.readFile(capYamlPath, 'utf8');
  const config = CapConfigSchema.parse(YAML.parse(capRaw));

  // 1. Rules (rules/L0-core.md + rules/L1-scoped/*.md)
  const rules: RuleDefinition[] = [];
  const l0Path = path.join(rootDir, 'rules', 'L0-core.md');
  if (await pathExists(l0Path)) {
    const raw = await fs.readFile(l0Path, 'utf8');
    const fm = parseMarkdownFrontmatter(raw);
    rules.push(
      RuleDefinitionSchema.parse({
        id: 'L0-core',
        layer: 'L0',
        title: typeof fm.data.title === 'string' ? fm.data.title : 'L0 Core Rules',
        file: 'rules/L0-core.md',
        content: raw,
        alwaysOn: true,
        description:
          typeof fm.data.description === 'string' ? fm.data.description : undefined,
      }),
    );
  }

  const l1Dir = path.join(rootDir, 'rules', 'L1-scoped');
  if (await pathExists(l1Dir)) {
    const entries = (await fs.readdir(l1Dir, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(l1Dir, entry.name);
      const raw = await fs.readFile(full, 'utf8');
      const fm = parseMarkdownFrontmatter(raw);
      const pathsVal = Array.isArray(fm.data.paths)
        ? fm.data.paths.map(String)
        : typeof fm.data.paths === 'string'
          ? [fm.data.paths]
          : undefined;
      rules.push(
        RuleDefinitionSchema.parse({
          id: path.basename(entry.name, '.md'),
          layer: 'L1',
          title: typeof fm.data.title === 'string' ? fm.data.title : undefined,
          file: `rules/L1-scoped/${entry.name}`,
          content: raw,
          paths: pathsVal,
          alwaysOn: false,
          description:
            typeof fm.data.description === 'string'
              ? fm.data.description
              : undefined,
        }),
      );
    }
  }

  // 2. Anti-patterns (rules/anti-patterns.yaml)
  let antiPatterns: AntiPattern[] = [];
  const antiPath = path.join(rootDir, 'rules', 'anti-patterns.yaml');
  if (await pathExists(antiPath)) {
    const raw = await fs.readFile(antiPath, 'utf8');
    antiPatterns = AntiPatternsFileSchema.parse(YAML.parse(raw) ?? {}).anti_patterns;
  }

  // 3. Skills (skills/<name>/SKILL.md)
  const skills: SkillDefinition[] = [];
  const skillsDir = path.join(rootDir, 'skills');
  if (await pathExists(skillsDir)) {
    const entries = (await fs.readdir(skillsDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const skillDir = path.join(skillsDir, entry.name);
      const skillFile = path.join(skillDir, 'SKILL.md');
      if (!(await pathExists(skillFile))) continue;
      const rawContent = await fs.readFile(skillFile, 'utf8');
      const fm = parseMarkdownFrontmatter(rawContent);
      const frontmatter = SkillFrontmatterSchema.parse(fm.data);
      skills.push({
        name: frontmatter.name,
        dir: skillDir,
        skillFile,
        frontmatter,
        body: fm.body,
        rawContent,
        scripts: await listRelFiles(path.join(skillDir, 'scripts')),
        references: await listRelFiles(path.join(skillDir, 'references')),
        evals: await listRelFiles(path.join(skillDir, 'evals')),
      });
    }
  }

  // 4. Unified Hooks (hooks/hooks.yaml)
  let hooks: UnifiedHook[] = [];
  const hooksPath = path.join(rootDir, 'hooks', 'hooks.yaml');
  if (await pathExists(hooksPath)) {
    const raw = await fs.readFile(hooksPath, 'utf8');
    hooks = HooksFileSchema.parse(YAML.parse(raw) ?? {}).hooks;
  }

  // 5. Subagents (subagents/*.yaml)
  const subagents: SubagentDefinition[] = [];
  const subagentsDir = path.join(rootDir, 'subagents');
  if (await pathExists(subagentsDir)) {
    const entries = (await fs.readdir(subagentsDir, { withFileTypes: true }))
      .filter((e) => e.isFile() && (e.name.endsWith('.yaml') || e.name.endsWith('.yml')))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const raw = await fs.readFile(path.join(subagentsDir, entry.name), 'utf8');
      subagents.push(SubagentSchema.parse(YAML.parse(raw)));
    }
  }

  // 6. MCP Servers (mcp/servers.yaml)
  let mcpServers: McpServerDefinition[] = [];
  const mcpPath = path.join(rootDir, 'mcp', 'servers.yaml');
  if (await pathExists(mcpPath)) {
    const raw = await fs.readFile(mcpPath, 'utf8');
    mcpServers = McpServersFileSchema.parse(YAML.parse(raw) ?? {}).servers;
  }

  return {
    rootDir,
    config,
    rules,
    skills,
    hooks,
    subagents,
    mcpServers,
    antiPatterns,
  };
}
