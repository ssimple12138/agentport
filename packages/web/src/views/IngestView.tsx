import { useMemo, useState } from 'react';
import {
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit3,
  FileText,
  GitCommitHorizontal,
  History,
  Lock,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { cn } from '../lib/cn';
import type {
  IngestApproveDecision,
  IngestApproveResponse,
  IngestCandidate,
  IngestCandidateKind,
  IngestRunRequest,
  IngestRunResponse,
  ThemeMode,
} from '../lib/types';
import { Badge, TierBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardHeader, StatCard } from '../components/ui/Card';
import { DiffViewer } from '../components/ui/DiffViewer';

const KIND_META: Record<
  IngestCandidateKind,
  { label: string; tone: 'sky' | 'emerald' | 'amber' | 'rose' | 'neutral' }
> = {
  'rule-l0': { label: 'L0 常驻规则', tone: 'sky' },
  'rule-l1': { label: 'L1 条件规则', tone: 'sky' },
  'skill-draft': { label: 'Skill 草案', tone: 'emerald' },
  'anti-pattern': { label: '反模式护栏', tone: 'amber' },
  'hook-guard': { label: 'PreToolUse Hook', tone: 'rose' },
  'eval-seed': { label: 'Eval 种子', tone: 'neutral' },
};

const SOURCE_LABELS: Record<
  IngestCandidate['evidence'][number]['source'],
  string
> = {
  'claude-history': 'Claude 历史输入',
  'claude-memory': 'Claude Auto-Memory',
  'codex-memory': 'Codex Memory',
  'git-log': 'Git 提交历史',
  'cnb-cli': 'CNB 只读 PR',
  'static-config': '静态配置扫描',
};

type DecisionChoice = IngestApproveDecision['action'] | 'pending';

function synthesizeBaselineBefore(cand: IngestCandidate): string {
  const sampleLines = cand.evidence
    .flatMap((e) => e.redactedSamples)
    .slice(0, 3)
    .map((s) => `# 原始脱敏信号: ${s}`)
    .join('\n');
  return `# 未结构化历史片段 (${cand.targetFile})\n${sampleLines || '# (新生成资产，无既有文件)'}`;
}

export function IngestView({
  ingestData,
  loading,
  approving,
  error,
  lastApproveResult,
  theme,
  onRunIngest,
  onApprove,
}: {
  ingestData: IngestRunResponse | null;
  loading: boolean;
  approving: boolean;
  error: string | null;
  lastApproveResult: IngestApproveResponse | null;
  theme: ThemeMode;
  onRunIngest: (req: IngestRunRequest) => void;
  onApprove: (decisions: IngestApproveDecision[]) => void;
}) {
  const [withCnb, setWithCnb] = useState(true);
  const [useCluster, setUseCluster] = useState(false);
  const [maxCommits, setMaxCommits] = useState(500);
  const [kindFilter, setKindFilter] = useState<'all' | IngestCandidateKind>(
    'all',
  );
  const [reasoningOpen, setReasoningOpen] = useState(true);
  const [expandedEvidence, setExpandedEvidence] = useState<
    Record<string, boolean>
  >({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editedDrafts, setEditedDrafts] = useState<Record<string, string>>({});
  const [decisions, setDecisions] = useState<Record<string, DecisionChoice>>(
    {},
  );

  const candidates = ingestData?.candidates ?? [];

  const filteredCandidates = useMemo(() => {
    if (kindFilter === 'all') return candidates;
    return candidates.filter((c) => c.kind === kindFilter);
  }, [candidates, kindFilter]);

  const getChoice = (cand: IngestCandidate): DecisionChoice => {
    if (decisions[cand.id]) return decisions[cand.id]!;
    if (cand.status === 'approved') {
      return cand.recommendedTier === 'L2-private'
        ? 'approve-l2'
        : 'approve-l1';
    }
    if (cand.status === 'rejected') return 'reject';
    return 'pending';
  };

  const summaryCounts = useMemo(() => {
    let l1 = 0;
    let l2 = 0;
    let reject = 0;
    for (const c of candidates) {
      const choice = getChoice(c);
      if (choice === 'approve-l1') l1 += 1;
      else if (choice === 'approve-l2') l2 += 1;
      else if (choice === 'reject') reject += 1;
    }
    return { l1, l2, reject, totalSelected: l1 + l2 + reject };
  }, [candidates, decisions]);

  const handleSelectAllRecommended = () => {
    const next: Record<string, DecisionChoice> = {};
    for (const c of candidates) {
      next[c.id] =
        c.recommendedTier === 'L2-private' ? 'approve-l2' : 'approve-l1';
    }
    setDecisions(next);
  };

  const handleSubmitApprove = () => {
    const payload: IngestApproveDecision[] = [];
    for (const c of candidates) {
      const action = getChoice(c);
      if (action === 'pending') continue;
      payload.push({
        candidateId: c.id,
        action,
        ...(editedDrafts[c.id] !== undefined
          ? { editedContent: editedDrafts[c.id] }
          : {}),
      });
    }
    if (payload.length > 0) {
      onApprove(payload);
    }
  };

  const stats = ingestData?.stats;

  return (
    <div className="space-y-5">
      {/* Control Bar */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              loading={loading}
              icon={<Play className="h-3.5 w-3.5" />}
              onClick={() =>
                onRunIngest({
                  withCnb,
                  useCluster,
                  maxCommits,
                })
              }
            >
              运行本地习惯萃取
            </Button>

            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--ap-text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={withCnb}
                onChange={(e) => setWithCnb(e.target.checked)}
                className="accent-sky-500"
              />
              启用 CNB 只读 PR 统计
            </label>

            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--ap-text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={useCluster}
                onChange={(e) => setUseCluster(e.target.checked)}
                className="accent-sky-500"
              />
              纯文本无工具语义聚类
            </label>

            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--ap-text-secondary)]">
              提交上限
              <select
                value={maxCommits}
                onChange={(e) => setMaxCommits(Number(e.target.value))}
                className="h-7 rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2 font-mono text-xs text-[var(--ap-text)] outline-none"
              >
                <option value={200}>200</option>
                <option value={500}>500</option>
                <option value={1000}>1,000</option>
              </select>
            </label>
          </div>

          {ingestData && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ap-text-muted)]">
              <Badge tone={ingestData.dlpResult.passed ? 'emerald' : 'rose'}>
                {ingestData.dlpResult.passed ? (
                  <ShieldCheck className="h-3 w-3 shrink-0" />
                ) : (
                  <ShieldAlert className="h-3 w-3 shrink-0" />
                )}
                DLP 扫描 {ingestData.dlpResult.scannedFiles} 文件 ·{' '}
                {ingestData.dlpResult.blockedCount === 0
                  ? '零泄露'
                  : `拦截 ${ingestData.dlpResult.blockedCount} 处`}
              </Badge>
              <span className="whitespace-nowrap font-mono tabular-nums">
                {ingestData.durationMs} ms
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            萃取接口报错：{error}
          </div>
        )}
      </Card>

      {/* Source Statistics Strip */}
      {stats && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatCard
            label="本地历史输入"
            value={stats.claudeHistoryEntries.toLocaleString()}
            hint={`含 ${stats.autoMemoryFiles} 份 Auto-Memory`}
            icon={<History className="h-4 w-4 text-sky-500" />}
          />
          <StatCard
            label="30s 内连发追偏"
            value={stats.repeatCorrectionCount.toLocaleString()}
            hint="高信号反模式与推进约束来源"
            tone="amber"
            icon={<Sparkles className="h-4 w-4 text-amber-500" />}
          />
          <StatCard
            label="Git 提交扫描"
            value={stats.gitCommitsScanned.toLocaleString()}
            hint={`其中 fix 提交 ${stats.fixCommitCount} 笔`}
            icon={<GitCommitHorizontal className="h-4 w-4 text-sky-500" />}
          />
          <StatCard
            label="fix 伴随回归测试率"
            value={`${(stats.fixWithRegressionRatio * 100).toFixed(1)}%`}
            hint={`${stats.fixWithRegressionCount} / ${stats.fixCommitCount} 笔含 *.regression.test.*`}
            tone="emerald"
            icon={<CheckCircle2 className="h-4 w-4 text-emerald-500" />}
          />
          <Card className="col-span-2 flex flex-col justify-between p-3.5 lg:col-span-1">
            <div className="text-xs font-medium text-[var(--ap-text-secondary)]">
              高频调用 Skills Top-N
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {stats.topSkills.slice(0, 5).map((s) => (
                <span
                  key={s.name}
                  className="inline-flex items-center gap-1 rounded border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ap-text)]"
                >
                  {s.name}
                  <span className="text-sky-600 dark:text-sky-400 tabular-nums">
                    {s.count}
                  </span>
                </span>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* AI-Elements / Prompt-Kit Style Collapsible Reasoning Card */}
      {ingestData && (
        <Card className="overflow-hidden border-sky-500/25">
          <button
            type="button"
            onClick={() => setReasoningOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-3 bg-sky-500/6 px-4 py-2.5 text-left cursor-pointer hover:bg-sky-500/10 transition-colors"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Brain className="h-4 w-4 shrink-0 text-sky-500" />
              <span className="text-xs font-semibold text-[var(--ap-text)]">
                本地萃取推理链路与隐私合规轨迹 · Chain-of-Provenance
              </span>
              <Badge tone="sky" className="font-mono">
                3 阶段完成
              </Badge>
            </div>
            {reasoningOpen ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-[var(--ap-text-muted)]" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--ap-text-muted)]" />
            )}
          </button>

          {reasoningOpen && (
            <div className="grid gap-3 border-t border-[var(--ap-border)] p-4 md:grid-cols-3">
              <div className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 p-3">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ap-text)]">
                  <span>1. 确定性本地矿工（零外传）</span>
                  <span className="font-mono text-emerald-500">DONE</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ap-text-secondary)]">
                  只读解析历史队列纠偏、Auto-Memory 与 Git 提交记录，筛出高频重复纪律（重复 ≥ 3 次）与高信号回归规律。
                </p>
              </div>
              <div className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 p-3">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ap-text)]">
                  <span>2. 五道防线 DLP 脱敏关口</span>
                  <span className="font-mono text-emerald-500">CLEAN</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ap-text-secondary)]">
                  动态 .env.private 精确值 + Base64/Hex/URL 解码复检 + 私有词黑名单；检测到{' '}
                  <span className="font-mono tabular-nums text-[var(--ap-text)]">
                    {ingestData.dlpResult.templateSuggestions.length}
                  </span>{' '}
                  项可模板化变量。
                </p>
              </div>
              <div className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 p-3">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ap-text)]">
                  <span>3. CAP 分层候选生成</span>
                  <span className="font-mono text-sky-500">
                    {candidates.length} 候选
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ap-text-secondary)]">
                  自动区分适合下沉为 PreToolUse Hook 的确定性安全项与适合进 L1/L2 的轻量规则草案，等待人工勾选审批。
                </p>
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Approval Sticky Toolbar */}
      <Card className="p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', '全部候选'],
                ['rule-l0', 'L0 规则'],
                ['rule-l1', 'L1 条件规则'],
                ['skill-draft', 'Skill'],
                ['anti-pattern', '反模式'],
                ['hook-guard', 'Hook 护栏'],
                ['eval-seed', 'Eval 种子'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setKindFilter(k)}
                className={cn(
                  'rounded-md border px-2.5 py-1 text-xs transition-colors cursor-pointer',
                  kindFilter === k
                    ? 'border-sky-500/60 bg-sky-500/12 font-medium text-sky-700 dark:text-sky-300'
                    : 'border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 text-[var(--ap-text-secondary)] hover:text-[var(--ap-text)]',
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="secondary"
              onClick={handleSelectAllRecommended}
            >
              按推荐分层全选
            </Button>
            <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[var(--ap-text-muted)]">
              <span className="text-emerald-600 dark:text-emerald-400">
                L1:{summaryCounts.l1}
              </span>
              <span className="text-amber-600 dark:text-amber-400">
                L2:{summaryCounts.l2}
              </span>
              <span className="text-rose-600 dark:text-rose-400">
                弃:{summaryCounts.reject}
              </span>
            </div>
            <Button
              variant="emerald"
              size="sm"
              loading={approving}
              disabled={summaryCounts.totalSelected === 0}
              icon={<Check className="h-3.5 w-3.5" />}
              onClick={handleSubmitApprove}
            >
              审批并安全落盘 ({summaryCounts.totalSelected})
            </Button>
          </div>
        </div>

        {/* Last Approve Result Feedback */}
        {lastApproveResult && (
          <div
            className={cn(
              'mt-3 rounded-lg border px-3 py-2.5 text-xs',
              lastApproveResult.blockedByDlp
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
            )}
          >
            {lastApproveResult.blockedByDlp ? (
              <div className="flex items-center gap-2 font-medium">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                Fail-Closed DLP 拦截了本次 L1 落盘，请脱敏或改为落入 L2 私有层后重试。
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-2 font-medium">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                  审批落盘成功：已写入 {lastApproveResult.appliedCount} 项，丢弃{' '}
                  {lastApproveResult.rejectedCount} 项
                </div>
                {lastApproveResult.writtenFiles.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {lastApproveResult.writtenFiles.map((f) => (
                      <span
                        key={f}
                        className="rounded border border-emerald-500/30 bg-[var(--ap-surface)] px-1.5 py-0.5 font-mono text-[10px]"
                      >
                        {f}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Candidate Cards Grid */}
      <div className="space-y-4">
        {filteredCandidates.map((cand) => {
          const choice = getChoice(cand);
          const kindMeta = KIND_META[cand.kind];
          const evidenceOpen = expandedEvidence[cand.id] ?? false;
          const isEditing = editingId === cand.id;
          const draftContent = editedDrafts[cand.id] ?? cand.draftContent;

          return (
            <Card
              key={cand.id}
              className={cn(
                'overflow-hidden transition-colors',
                choice === 'approve-l1' && 'border-emerald-500/50',
                choice === 'approve-l2' && 'border-amber-500/50',
                choice === 'reject' && 'border-rose-500/30 opacity-70',
              )}
            >
              {/* Card Top Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--ap-border)] p-4">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={kindMeta.tone}>{kindMeta.label}</Badge>
                    <TierBadge tier={cand.recommendedTier} />
                    {cand.dlpClean ? (
                      <Badge tone="emerald">
                        <Lock className="h-3 w-3" />
                        DLP Clean
                      </Badge>
                    ) : (
                      <Badge tone="rose">
                        <ShieldAlert className="h-3 w-3" />
                        需二次脱敏
                      </Badge>
                    )}
                    <span className="font-mono text-[11px] tabular-nums text-[var(--ap-text-muted)]">
                      置信度 {Math.round(cand.confidence * 100)}%
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--ap-text-muted)]">
                      · +{(cand.estimatedBytes / 1024).toFixed(2)} KB
                    </span>
                  </div>

                  <h4 className="text-sm font-semibold text-[var(--ap-text)]">
                    {cand.title}
                  </h4>
                  <p className="text-xs leading-relaxed text-[var(--ap-text-secondary)]">
                    {cand.summary}
                  </p>
                  <div className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-[var(--ap-text-muted)]">
                    <FileText className="h-3 w-3 shrink-0" />
                    <span className="truncate">目标路径：{cand.targetFile}</span>
                  </div>
                </div>

                {/* Action Decision Group */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setDecisions((prev) => ({
                        ...prev,
                        [cand.id]:
                          choice === 'approve-l1' ? 'pending' : 'approve-l1',
                      }))
                    }
                    className={cn(
                      'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                      choice === 'approve-l1'
                        ? 'border-emerald-500 bg-emerald-600 text-white dark:bg-emerald-500 dark:text-slate-950'
                        : 'border-[var(--ap-border-strong)] bg-[var(--ap-elevated)] text-[var(--ap-text-secondary)] hover:text-[var(--ap-text)]',
                    )}
                  >
                    <Check className="h-3.5 w-3.5" />
                    落 L1 公开
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDecisions((prev) => ({
                        ...prev,
                        [cand.id]:
                          choice === 'approve-l2' ? 'pending' : 'approve-l2',
                      }))
                    }
                    className={cn(
                      'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                      choice === 'approve-l2'
                        ? 'border-amber-500 bg-amber-500 text-slate-950'
                        : 'border-[var(--ap-border-strong)] bg-[var(--ap-elevated)] text-[var(--ap-text-secondary)] hover:text-[var(--ap-text)]',
                    )}
                  >
                    <Lock className="h-3.5 w-3.5" />
                    落 L2 私有
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDecisions((prev) => ({
                        ...prev,
                        [cand.id]: choice === 'reject' ? 'pending' : 'reject',
                      }))
                    }
                    className={cn(
                      'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                      choice === 'reject'
                        ? 'border-rose-500 bg-rose-500/20 text-rose-700 dark:text-rose-300'
                        : 'border-[var(--ap-border)] bg-transparent text-[var(--ap-text-muted)] hover:bg-[var(--ap-elevated)] hover:text-rose-500',
                    )}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    丢弃
                  </button>
                </div>
              </div>

              {/* Collapsible Evidence Provenance */}
              <div className="border-b border-[var(--ap-border)] bg-[var(--ap-elevated)]/25 px-4 py-2">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedEvidence((prev) => ({
                      ...prev,
                      [cand.id]: !evidenceOpen,
                    }))
                  }
                  className="flex w-full items-center justify-between text-xs font-medium text-[var(--ap-text-secondary)] hover:text-[var(--ap-text)] cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    {evidenceOpen ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    证据溯源（{cand.evidence.length} 个来源，共{' '}
                    <span className="font-mono tabular-nums">
                      {cand.evidence.reduce((acc, e) => acc + e.count, 0)}
                    </span>{' '}
                    次实证信号）
                  </span>
                  <span className="text-[11px] text-[var(--ap-text-muted)]">
                    {evidenceOpen ? '收起证据' : '展开脱敏摘录'}
                  </span>
                </button>

                {evidenceOpen && (
                  <div className="mt-2.5 space-y-2 pb-1">
                    {cand.evidence.map((ev, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-surface)] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <Badge tone="neutral">
                            {SOURCE_LABELS[ev.source]}
                          </Badge>
                          <span className="font-mono tabular-nums text-[var(--ap-text-muted)]">
                            命中 {ev.count} 次
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[var(--ap-text)]">
                          {ev.summary}
                        </p>
                        {ev.redactedSamples.length > 0 && (
                          <div className="mt-1.5 space-y-1">
                            {ev.redactedSamples.map((sample, sIdx) => (
                              <div
                                key={sIdx}
                                className="rounded bg-[var(--ap-elevated)]/70 px-2 py-1 font-mono text-[11px] text-[var(--ap-text-secondary)]"
                              >
                                {sample}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* DLP Diff Preview + Optional Inline Edit */}
              <div className="p-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--ap-text-muted)]">
                    DLP 脱敏与结构化草案 Diff
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditingId(isEditing ? null : cand.id)}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-sky-600 hover:bg-sky-500/10 dark:text-sky-400 cursor-pointer"
                  >
                    <Edit3 className="h-3 w-3" />
                    {isEditing ? '完成编辑（查看 Diff）' : '落盘前微调文案'}
                  </button>
                </div>

                {isEditing ? (
                  <textarea
                    value={draftContent}
                    onChange={(e) =>
                      setEditedDrafts((prev) => ({
                        ...prev,
                        [cand.id]: e.target.value,
                      }))
                    }
                    rows={8}
                    className="w-full rounded-lg border border-sky-500/50 bg-[var(--ap-code-bg)] p-3 font-mono text-xs leading-relaxed text-[var(--ap-text)] outline-none"
                  />
                ) : (
                  <DiffViewer
                    before={synthesizeBaselineBefore(cand)}
                    after={draftContent}
                    beforeLabel="原始脱敏证据摘录"
                    afterLabel={`CAP 结构化草案 (${cand.targetFile})`}
                    title={cand.targetFile}
                    defaultMode="unified"
                    theme={theme}
                    maxHeightClass="max-h-[260px]"
                  />
                )}
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
