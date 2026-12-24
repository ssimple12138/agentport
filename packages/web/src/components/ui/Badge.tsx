import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import {
  TARGET_META,
  type ApiCapabilityLevel,
  type ApiScanFinding,
  type PrivacyTier,
  type TargetId,
} from '../../lib/types';

export type BadgeTone = 'emerald' | 'sky' | 'amber' | 'rose' | 'neutral';

const TONE_STYLES: Record<BadgeTone, string> = {
  emerald:
    'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  sky: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  amber:
    'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  rose: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  neutral:
    'border-[var(--ap-border)] bg-[var(--ap-elevated)] text-[var(--ap-text-secondary)]',
};

export function Badge({
  tone = 'neutral',
  className,
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap',
        TONE_STYLES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function CapabilityBadge({
  level,
  className,
}: {
  level: ApiCapabilityLevel;
  className?: string;
}) {
  const tone: BadgeTone =
    level === 'Native'
      ? 'emerald'
      : level === 'Adapted'
        ? 'sky'
        : level === 'Emulated'
          ? 'amber'
          : 'rose';
  return (
    <Badge tone={tone} className={cn('font-mono', className)}>
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          level === 'Native' && 'bg-emerald-500',
          level === 'Adapted' && 'bg-sky-500',
          level === 'Emulated' && 'bg-amber-500',
          level === 'Unsupported' && 'bg-rose-500',
        )}
      />
      {level}
    </Badge>
  );
}

export function SeverityBadge({
  severity,
  className,
}: {
  severity: ApiScanFinding['severity'];
  className?: string;
}) {
  const map: Record<
    ApiScanFinding['severity'],
    { tone: BadgeTone; label: string }
  > = {
    critical: { tone: 'rose', label: 'Critical' },
    error: { tone: 'rose', label: 'Error' },
    warn: { tone: 'amber', label: 'Warn' },
    info: { tone: 'sky', label: 'Info' },
  };
  const cfg = map[severity];
  return (
    <Badge tone={cfg.tone} className={cn('font-mono uppercase', className)}>
      {cfg.label}
    </Badge>
  );
}

export function TierBadge({
  tier,
  className,
}: {
  tier: PrivacyTier;
  className?: string;
}) {
  const map: Record<PrivacyTier, { tone: BadgeTone; label: string }> = {
    'L1-public': { tone: 'emerald', label: 'L1 公开习惯' },
    'L2-private': { tone: 'amber', label: 'L2 私有混合' },
    'L3-workspace': { tone: 'sky', label: 'L3 团队桥接' },
  };
  const cfg = map[tier];
  return (
    <Badge tone={cfg.tone} className={className}>
      {cfg.label}
    </Badge>
  );
}

export function TargetBadge({
  target,
  short = false,
  className,
}: {
  target: TargetId | 'cross-target';
  short?: boolean;
  className?: string;
}) {
  if (target === 'cross-target') {
    return (
      <Badge tone="neutral" className={className}>
        跨端共用
      </Badge>
    );
  }
  const meta = TARGET_META[target];
  return (
    <Badge tone="neutral" className={cn('font-mono', className)}>
      {short ? meta.short : meta.label}
    </Badge>
  );
}
