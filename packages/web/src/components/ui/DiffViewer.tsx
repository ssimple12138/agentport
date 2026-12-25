import { useMemo, useState } from 'react';
import { Columns2, FileCode2, Rows3 } from 'lucide-react';
import { cn } from '../../lib/cn';
import {
  buildRowsFromPatch,
  buildRowsFromStrings,
  type DiffRow,
} from '../../lib/diff-parser';
import type { ThemeMode } from '../../lib/types';
import { CodeBlock } from './CodeBlock';

interface SplitRow {
  leftNum?: number;
  leftText?: string;
  leftKind?: 'context' | 'remove' | 'empty' | 'hunk';
  rightNum?: number;
  rightText?: string;
  rightKind?: 'context' | 'add' | 'empty' | 'hunk';
}

function toSplitRows(rows: DiffRow[]): SplitRow[] {
  const split: SplitRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i]!;
    if (row.kind === 'hunk') {
      split.push({
        leftKind: 'hunk',
        rightKind: 'hunk',
        leftText: row.text,
        rightText: '',
      });
      i += 1;
      continue;
    }
    if (row.kind === 'context') {
      split.push({
        leftNum: row.oldNum,
        leftText: row.text,
        leftKind: 'context',
        rightNum: row.newNum,
        rightText: row.text,
        rightKind: 'context',
      });
      i += 1;
      continue;
    }

    const removes: DiffRow[] = [];
    const adds: DiffRow[] = [];
    while (i < rows.length && rows[i]!.kind === 'remove') {
      removes.push(rows[i]!);
      i += 1;
    }
    while (i < rows.length && rows[i]!.kind === 'add') {
      adds.push(rows[i]!);
      i += 1;
    }
    const maxLen = Math.max(removes.length, adds.length);
    for (let k = 0; k < maxLen; k += 1) {
      const rem = removes[k];
      const add = adds[k];
      split.push({
        leftNum: rem?.oldNum,
        leftText: rem?.text,
        leftKind: rem ? 'remove' : 'empty',
        rightNum: add?.newNum,
        rightText: add?.text,
        rightKind: add ? 'add' : 'empty',
      });
    }
  }
  return split;
}

export function DiffViewer({
  before,
  after,
  patch,
  beforeLabel = '变更前',
  afterLabel = '变更后',
  title,
  lang = 'text',
  theme = 'dark',
  defaultMode = 'unified',
  allowShikiPreview = false,
  maxHeightClass = 'max-h-[380px]',
  className,
}: {
  before?: string;
  after?: string;
  patch?: string;
  beforeLabel?: string;
  afterLabel?: string;
  title?: string;
  lang?: string;
  theme?: ThemeMode;
  defaultMode?: 'unified' | 'split';
  allowShikiPreview?: boolean;
  maxHeightClass?: string;
  className?: string;
}) {
  const [viewMode, setViewMode] = useState<'unified' | 'split' | 'shiki'>(
    defaultMode,
  );

  const { rows, afterContent, addCount, removeCount, fallbackMode } = useMemo(() => {
    const patchResult =
      patch !== undefined ? buildRowsFromPatch(patch) : null;
    const computedRows = patchResult
      ? patchResult.rows
      : buildRowsFromStrings(before ?? '', after ?? '');
    const reconstructed = patchResult
      ? patchResult.reconstructedAfter
      : (after ?? '');
    let adds = 0;
    let removes = 0;
    for (const r of computedRows) {
      if (r.kind === 'add') adds += 1;
      if (r.kind === 'remove') removes += 1;
    }
    return {
      rows: computedRows,
      afterContent: reconstructed,
      addCount: adds,
      removeCount: removes,
      fallbackMode: patchResult?.fallbackMode ?? false,
    };
  }, [before, after, patch]);

  const splitRows = useMemo(() => toSplitRows(rows), [rows]);

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-[var(--ap-border)] bg-[var(--ap-code-bg)]',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ap-border)] bg-[var(--ap-elevated)]/60 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          {title && (
            <span className="truncate font-mono text-[11px] font-medium text-[var(--ap-text)]">
              {title}
            </span>
          )}
          <span className="font-mono text-[11px] tabular-nums text-emerald-600 dark:text-emerald-400">
            +{addCount}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-rose-600 dark:text-rose-400">
            -{removeCount}
          </span>
          {fallbackMode && (
            <span
              className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0 font-mono text-[10px] text-amber-700 dark:text-amber-300 whitespace-nowrap"
              title="补丁 hunk 头行数存在偏差，已自动切换为行级安全着色渲染"
            >
              兼容渲染
            </span>
          )}
        </div>
        <div className="inline-flex items-center rounded-md border border-[var(--ap-border)] bg-[var(--ap-surface)] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setViewMode('unified')}
            className={cn(
              'inline-flex items-center gap-1 rounded px-2 py-0.5 cursor-pointer transition-colors',
              viewMode === 'unified'
                ? 'bg-[var(--ap-elevated)] text-[var(--ap-text)] font-medium'
                : 'text-[var(--ap-text-muted)] hover:text-[var(--ap-text)]',
            )}
          >
            <Rows3 className="h-3 w-3" />
            Unified
          </button>
          <button
            type="button"
            onClick={() => setViewMode('split')}
            className={cn(
              'inline-flex items-center gap-1 rounded px-2 py-0.5 cursor-pointer transition-colors',
              viewMode === 'split'
                ? 'bg-[var(--ap-elevated)] text-[var(--ap-text)] font-medium'
                : 'text-[var(--ap-text-muted)] hover:text-[var(--ap-text)]',
            )}
          >
            <Columns2 className="h-3 w-3" />
            Split
          </button>
          {allowShikiPreview && (
            <button
              type="button"
              onClick={() => setViewMode('shiki')}
              className={cn(
                'inline-flex items-center gap-1 rounded px-2 py-0.5 cursor-pointer transition-colors',
                viewMode === 'shiki'
                  ? 'bg-[var(--ap-elevated)] text-[var(--ap-text)] font-medium'
                  : 'text-[var(--ap-text-muted)] hover:text-[var(--ap-text)]',
              )}
            >
              <FileCode2 className="h-3 w-3" />
              Shiki 高亮
            </button>
          )}
        </div>
      </div>

      {viewMode === 'shiki' ? (
        <CodeBlock
          code={afterContent || patch || ''}
          lang={lang}
          theme={theme}
          maxHeightClass={maxHeightClass}
          className="rounded-none border-0"
        />
      ) : rows.length === 0 ? (
        <div className="px-4 py-8 text-center font-mono text-xs text-[var(--ap-text-muted)]">
          文件内容无变更
        </div>
      ) : viewMode === 'unified' ? (
        <div className={cn('overflow-auto font-mono text-xs leading-5', maxHeightClass)}>
          <table className="w-full border-collapse">
            <tbody>
              {rows.map((row, idx) => (
                <tr
                  key={idx}
                  className={cn(
                    row.kind === 'add' && 'bg-emerald-500/12',
                    row.kind === 'remove' && 'bg-rose-500/12',
                    row.kind === 'hunk' && 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
                  )}
                >
                  <td className="w-10 select-none border-r border-[var(--ap-border)] px-2 py-0.5 text-right text-[10px] tabular-nums text-[var(--ap-text-muted)]">
                    {row.oldNum ?? ''}
                  </td>
                  <td className="w-10 select-none border-r border-[var(--ap-border)] px-2 py-0.5 text-right text-[10px] tabular-nums text-[var(--ap-text-muted)]">
                    {row.newNum ?? ''}
                  </td>
                  <td
                    className={cn(
                      'w-5 select-none px-1.5 py-0.5 text-center font-semibold',
                      row.kind === 'add' && 'text-emerald-600 dark:text-emerald-400',
                      row.kind === 'remove' && 'text-rose-600 dark:text-rose-400',
                    )}
                  >
                    {row.kind === 'add' ? '+' : row.kind === 'remove' ? '-' : ''}
                  </td>
                  <td className="whitespace-pre-wrap break-all px-2 py-0.5 text-[var(--ap-text)]">
                    {row.text}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={cn('overflow-auto font-mono text-xs leading-5', maxHeightClass)}>
          <div className="grid grid-cols-2 border-b border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 text-[10px] font-sans font-medium text-[var(--ap-text-muted)]">
            <div className="border-r border-[var(--ap-border)] px-3 py-1">
              {beforeLabel}
            </div>
            <div className="px-3 py-1">{afterLabel}</div>
          </div>
          <table className="w-full table-fixed border-collapse">
            <tbody>
              {splitRows.map((row, idx) =>
                row.leftKind === 'hunk' ? (
                  <tr key={idx} className="bg-sky-500/10 text-sky-600 dark:text-sky-400">
                    <td colSpan={4} className="px-3 py-0.5 text-[11px]">
                      {row.leftText}
                    </td>
                  </tr>
                ) : (
                  <tr key={idx} className="border-b border-[var(--ap-border)]/40 last:border-b-0">
                    <td
                      className={cn(
                        'w-9 select-none border-r border-[var(--ap-border)] px-1.5 py-0.5 text-right text-[10px] tabular-nums text-[var(--ap-text-muted)]',
                        row.leftKind === 'remove' && 'bg-rose-500/15',
                      )}
                    >
                      {row.leftNum ?? ''}
                    </td>
                    <td
                      className={cn(
                        'w-[calc(50%-2.25rem)] border-r border-[var(--ap-border)] whitespace-pre-wrap break-all px-2 py-0.5 text-[var(--ap-text)]',
                        row.leftKind === 'remove' && 'bg-rose-500/12',
                        row.leftKind === 'empty' && 'bg-[var(--ap-elevated)]/30',
                      )}
                    >
                      {row.leftKind === 'remove' && (
                        <span className="mr-1.5 font-semibold text-rose-600 dark:text-rose-400">
                          -
                        </span>
                      )}
                      {row.leftText ?? ''}
                    </td>
                    <td
                      className={cn(
                        'w-9 select-none border-r border-[var(--ap-border)] px-1.5 py-0.5 text-right text-[10px] tabular-nums text-[var(--ap-text-muted)]',
                        row.rightKind === 'add' && 'bg-emerald-500/15',
                      )}
                    >
                      {row.rightNum ?? ''}
                    </td>
                    <td
                      className={cn(
                        'w-[calc(50%-2.25rem)] whitespace-pre-wrap break-all px-2 py-0.5 text-[var(--ap-text)]',
                        row.rightKind === 'add' && 'bg-emerald-500/12',
                        row.rightKind === 'empty' && 'bg-[var(--ap-elevated)]/30',
                      )}
                    >
                      {row.rightKind === 'add' && (
                        <span className="mr-1.5 font-semibold text-emerald-600 dark:text-emerald-400">
                          +
                        </span>
                      )}
                      {row.rightText ?? ''}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
