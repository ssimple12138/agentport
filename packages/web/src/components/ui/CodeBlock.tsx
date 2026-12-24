import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '../../lib/cn';
import { highlightCodeToHtml } from '../../lib/shiki';
import type { ThemeMode } from '../../lib/types';

export function CodeBlock({
  code,
  lang = 'text',
  theme,
  title,
  lineNumbers = true,
  maxHeightClass = 'max-h-[420px]',
  className,
}: {
  code: string;
  lang?: string;
  theme: ThemeMode;
  title?: string;
  lineNumbers?: boolean;
  maxHeightClass?: string;
  className?: string;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [highlightError, setHighlightError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    highlightCodeToHtml(code, lang, theme)
      .then((rendered) => {
        if (!cancelled) {
          setHtml(rendered);
          setHighlightError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setHtml(null);
          setHighlightError(
            err instanceof Error ? err.message : 'Syntax highlight fallback',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code, lang, theme]);

  const handleCopy = () => {
    if (!navigator.clipboard) return;
    navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      })
      .catch((err) => {
        setCopied(false);
        setHighlightError(
          `剪贴板写入受限: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  };

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-[var(--ap-border)] bg-[var(--ap-code-bg)]',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--ap-border)] bg-[var(--ap-elevated)]/60 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          {title && (
            <span className="truncate font-mono text-[11px] font-medium text-[var(--ap-text-secondary)]">
              {title}
            </span>
          )}
          <span className="rounded bg-[var(--ap-surface)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--ap-text-muted)] border border-[var(--ap-border)]">
            {lang}
          </span>
          {highlightError && (
            <span
              className="truncate text-[10px] text-amber-600 dark:text-amber-400"
              title={highlightError}
            >
              纯文本回退
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--ap-text-secondary)] hover:bg-[var(--ap-hover)] hover:text-[var(--ap-text)] cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-500" />
              已复制
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              复制
            </>
          )}
        </button>
      </div>
      <div className={cn('overflow-auto', maxHeightClass)}>
        {html ? (
          <div
            className={cn('ap-shiki', lineNumbers && 'ap-line-numbers')}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <pre className="m-0 overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-[var(--ap-text-secondary)]">
            <code>{code}</code>
          </pre>
        )}
      </div>
    </div>
  );
}
