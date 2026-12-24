import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export function Card({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'rounded-xl border border-[var(--ap-border)] bg-[var(--ap-surface)]',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  subtitle,
  action,
  icon,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ap-border)] px-4 py-3',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {icon && (
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] text-[var(--ap-text-secondary)]">
            {icon}
          </span>
        )}
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-[var(--ap-text)]">
            {title}
          </h3>
          {subtitle && (
            <p className="truncate text-xs text-[var(--ap-text-muted)]">
              {subtitle}
            </p>
          )}
        </div>
      </div>
      {action && <div className="flex items-center gap-2">{action}</div>}
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
  tone = 'neutral',
  icon,
  active,
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: 'neutral' | 'emerald' | 'sky' | 'amber' | 'rose';
  icon?: ReactNode;
  active?: boolean;
  onClick?: () => void;
}) {
  const accentText =
    tone === 'emerald'
      ? 'text-emerald-600 dark:text-emerald-400'
      : tone === 'sky'
        ? 'text-sky-600 dark:text-sky-400'
        : tone === 'amber'
          ? 'text-amber-600 dark:text-amber-400'
          : tone === 'rose'
            ? 'text-rose-600 dark:text-rose-400'
            : 'text-[var(--ap-text)]';

  const Wrapper = onClick ? 'button' : 'div';

  return (
    <Wrapper
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cn(
        'flex flex-col justify-between rounded-xl border bg-[var(--ap-surface)] p-3.5 text-left transition-colors',
        active
          ? 'border-sky-500/70 ring-1 ring-sky-500/30'
          : 'border-[var(--ap-border)]',
        onClick && 'cursor-pointer hover:border-[var(--ap-border-strong)]',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--ap-text-secondary)]">
          {label}
        </span>
        {icon && <span className="text-[var(--ap-text-muted)]">{icon}</span>}
      </div>
      <div className={cn('mt-2 font-mono text-2xl font-semibold tabular-nums', accentText)}>
        {value}
      </div>
      {hint && (
        <div className="mt-1 truncate text-[11px] text-[var(--ap-text-muted)]">
          {hint}
        </div>
      )}
    </Wrapper>
  );
}
