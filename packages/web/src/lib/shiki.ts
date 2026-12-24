import type { HighlighterCore } from 'shiki/core';
import type { ThemeMode } from './types';

export type SupportedCodeLang =
  | 'yaml'
  | 'json'
  | 'markdown'
  | 'typescript'
  | 'javascript'
  | 'diff'
  | 'bash'
  | 'powershell'
  | 'toml'
  | 'text';

const SUPPORTED_LANGS = new Set<string>([
  'yaml',
  'json',
  'markdown',
  'typescript',
  'javascript',
  'diff',
  'bash',
  'powershell',
  'toml',
]);

let highlighterPromise: Promise<HighlighterCore> | null = null;

export function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
      import('shiki/themes/github-dark-default.mjs'),
      import('shiki/themes/github-light-default.mjs'),
      import('shiki/langs/yaml.mjs'),
      import('shiki/langs/json.mjs'),
      import('shiki/langs/markdown.mjs'),
      import('shiki/langs/typescript.mjs'),
      import('shiki/langs/javascript.mjs'),
      import('shiki/langs/diff.mjs'),
      import('shiki/langs/bash.mjs'),
      import('shiki/langs/powershell.mjs'),
      import('shiki/langs/toml.mjs'),
    ])
      .then(
        ([
          { createHighlighterCore },
          { createJavaScriptRegexEngine },
          themeDark,
          themeLight,
          langYaml,
          langJson,
          langMarkdown,
          langTypescript,
          langJavascript,
          langDiff,
          langBash,
          langPowershell,
          langToml,
        ]) =>
          createHighlighterCore({
            themes: [themeDark.default, themeLight.default],
            langs: [
              langYaml.default,
              langJson.default,
              langMarkdown.default,
              langTypescript.default,
              langJavascript.default,
              langDiff.default,
              langBash.default,
              langPowershell.default,
              langToml.default,
            ],
            engine: createJavaScriptRegexEngine(),
          }),
      )
      .catch((err) => {
        highlighterPromise = null;
        throw err;
      });
  }
  return highlighterPromise;
}

export function inferLanguageFromPath(filePath: string): SupportedCodeLang {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'markdown';
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'javascript';
  }
  if (lower.endsWith('.diff') || lower.endsWith('.patch')) return 'diff';
  if (lower.endsWith('.sh')) return 'bash';
  if (lower.endsWith('.ps1')) return 'powershell';
  if (lower.endsWith('.toml')) return 'toml';
  return 'text';
}

export async function highlightCodeToHtml(
  code: string,
  lang: string,
  theme: ThemeMode,
): Promise<string> {
  const hl = await getHighlighter();
  const normalized =
    lang === 'yml'
      ? 'yaml'
      : lang === 'md'
        ? 'markdown'
        : lang === 'ts'
          ? 'typescript'
          : lang === 'js'
            ? 'javascript'
            : lang;
  const safeLang = SUPPORTED_LANGS.has(normalized) ? normalized : 'text';
  return hl.codeToHtml(code, {
    lang: safeLang,
    theme: theme === 'dark' ? 'github-dark-default' : 'github-light-default',
  });
}
