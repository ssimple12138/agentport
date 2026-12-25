import { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FolderGit2,
  Info,
  Lock,
  Play,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { DEMO_DLP_PREVIEW } from '../lib/mock-data';
import { extractScanBudgetMetrics } from '../lib/scan-budget';
import {
  ALL_TARGETS,
  TARGET_META,
  type ApiScanFinding,
  type ScanRequest,
  type ScanResponse,
  type TargetId,
  type ThemeMode,
  type WorkbenchViewId,
} from '../lib/types';
import {
  Badge,
  SeverityBadge,
  TargetBadge,
  TierBadge,
} from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardHeader, StatCard } from '../components/ui/Card';
import { DiffViewer } from '../components/ui/DiffViewer';

export function ScanView({
  scanData,
  loading,
  error,
  theme,
  onRunScan,
  onNavigate,
}: {
  scanData: ScanResponse | null;
  loading: boolean;
  error: string | null;
  theme: ThemeMode;
  onRunScan: (req?: ScanRequest) => void;
  onNavigate: (view: WorkbenchViewId) => void;
}) {
  const [workspaceInput, setWorkspaceInput] = useState('');
  const [severityFilter, setSeverityFilter] = useState<
    'all' | ApiScanFinding['severity']
  >('all');
  const [targetFilter, setTargetFilter] = useState<
    'all' | TargetId | 'cross-target'
  >('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const findings = scanData?.findings ?? [];

  const filteredFindings = useMemo(() => {
    const q = query.trim().toLowerCase();
    return findings.filter((item) => {
      if (severityFilter !== 'all' && item.severity !== severityFilter) {
        return false;
      }
      if (targetFilter !== 'all' && item.target !== targetFilter) {
        return false;
      }
      if (q) {
        const hay = `${item.title} ${item.detail} ${item.category} ${item.path ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [findings, severityFilter, targetFilter, query]);

  const selectedFinding = useMemo(() => {
    if (filteredFindings.length === 0) return null;
    return (
      filteredFindings.find((f) => f.id === selectedId) ?? filteredFindings[0]!
    );
  }, [filteredFindings, selectedId]);

  const budget = useMemo(() => extractScanBudgetMetrics(scanData), [scanData]);
  const bytesBarPct =
    budget.bytesRatio !== null ? Math.min(100, budget.bytesRatio) : 0;
  const tokensBarPct =
    budget.tokensRatio !== null ? Math.min(100, budget.tokensRatio) : 0;

  const handleScanClick = () => {
    onRunScan(
      workspaceInput.trim() ? { workspaceDir: workspaceInput.trim() } : {},
    );
  };

  return (
    <div className="space-y-5">
      {/* Top Action Bar */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-1 flex-wrap items-center gap-2.5 min-w-[260px]">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <FolderGit2 className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ap-text-muted)]" />
              <input
                type="text"
                value={workspaceInput}
                onChange={(e) => setWorkspaceInput(e.target.value)}
                placeholder="可选：指定工作区路径（留空则扫描默认工作区与主目录）"
                className="h-8 w-full rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/60 pl-8 pr-3 font-mono text-xs text-[var(--ap-text)] outline-none placeholder:text-[var(--ap-text-muted)] focus:border-sky-500"
              />
            </div>
            <Button
              variant="primary"
              loading={loading}
              icon={<Play className="h-3.5 w-3.5" />}
              onClick={handleScanClick}
            >
              执行只读扫描
            </Button>
          </div>

          {scanData && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ap-text-muted)]">
              <span className="font-mono tabular-nums">
                耗时 {scanData.durationMs} ms
              </span>
              <span>·</span>
              <span className="font-mono">{scanData.workspaceDirRedacted ?? scanData.homeDirRedacted}</span>
              <div className="flex items-center gap-1">
                {scanData.summary.detectedClients.map((client) => (
                  <TargetBadge key={client} target={client} short />
                ))}
              </div>
            </div>
          )}
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            扫描请求失败：{error}
          </div>
        )}
      </Card>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Critical · 静默失效 / 阻断"
          value={scanData?.summary.critical ?? 0}
          hint="24 KB 截断或 Hook fail-open"
          tone={(scanData?.summary.critical ?? 0) > 0 ? 'rose' : 'emerald'}
          icon={<AlertOctagon className="h-4 w-4 text-rose-500" />}
          active={severityFilter === 'critical'}
          onClick={() =>
            setSeverityFilter((prev) =>
              prev === 'critical' ? 'all' : 'critical',
            )
          }
        />
        <StatCard
          label="Error · 跨端硬缺陷"
          value={scanData?.summary.error ?? 0}
          hint="Matcher 缺失或技能路径硬编码"
          tone={(scanData?.summary.error ?? 0) > 0 ? 'rose' : 'emerald'}
          icon={<ShieldAlert className="h-4 w-4 text-rose-400" />}
          active={severityFilter === 'error'}
          onClick={() =>
            setSeverityFilter((prev) => (prev === 'error' ? 'all' : 'error'))
          }
        />
        <StatCard
          label="Warn · 降级 / 桥接缺口"
          value={scanData?.summary.warn ?? 0}
          hint="团队技能隐身 / CDP 冲突 / 异步降级"
          tone={(scanData?.summary.warn ?? 0) > 0 ? 'amber' : 'neutral'}
          icon={<AlertTriangle className="h-4 w-4 text-amber-500" />}
          active={severityFilter === 'warn'}
          onClick={() =>
            setSeverityFilter((prev) => (prev === 'warn' ? 'all' : 'warn'))
          }
        />
        <StatCard
          label="Info · 平台原生差异"
          value={scanData?.summary.info ?? 0}
          hint="如 statusLine 仅 Claude 原生"
          tone="sky"
          icon={<Info className="h-4 w-4 text-sky-500" />}
          active={severityFilter === 'info'}
          onClick={() =>
            setSeverityFilter((prev) => (prev === 'info' ? 'all' : 'info'))
          }
        />
      </div>

      {/* Rule Budget Meter (24 KB / 20k tokens) */}
      <Card
        className={cn(
          budget.overallStatus === 'overflow' && 'border-rose-500/40',
          budget.overallStatus === 'warn' && 'border-amber-500/40',
        )}
      >
        <CardHeader
          title="规则上下文预算监控（Antigravity 24 KB 单文件 / 20k tokens 总预算）"
          subtitle="防止工作区 AGENTS.md 与 L0 常驻规则在目标端触发尾部静默截断"
          action={
            <div className="flex flex-wrap items-center gap-1.5">
              {budget.truncatedBytes > 0 && (
                <Badge tone="rose" className="font-mono tabular-nums">
                  单文件截断 +{budget.truncatedBytes.toLocaleString()} B
                </Badge>
              )}
              {budget.overflowTokens > 0 && (
                <Badge tone="rose" className="font-mono tabular-nums">
                  总预算超限 +{budget.overflowTokens.toLocaleString()} tokens
                </Badge>
              )}
              {budget.overallStatus === 'warn' && (
                <Badge tone="amber">接近预算上限</Badge>
              )}
              {budget.overallStatus === 'ok' && (
                <Badge tone="emerald">预算健康</Badge>
              )}
            </div>
          }
        />
        <div className="grid gap-4 p-4 md:grid-cols-2">
          {/* 24 KB Byte Bar */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span
                className="font-medium text-[var(--ap-text)]"
                title={budget.singleFilePath ?? budget.singleFileName}
              >
                单文件字节占用（{budget.singleFileName}）
              </span>
              {budget.singleFileBytes !== null && budget.bytesRatio !== null ? (
                <span
                  className={cn(
                    'font-mono font-semibold tabular-nums',
                    budget.singleFileStatus === 'overflow'
                      ? 'text-rose-600 dark:text-rose-400'
                      : budget.singleFileStatus === 'warn'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-600 dark:text-emerald-400',
                  )}
                >
                  {budget.singleFileBytes.toLocaleString()} B /{' '}
                  {budget.maxSingleFileBytes.toLocaleString()} B (
                  {budget.bytesRatio}%)
                </span>
              ) : (
                <span className="font-mono font-medium text-emerald-600 dark:text-emerald-400">
                  未触发 18 KB 预警 / 24,000 B 上限
                </span>
              )}
            </div>
            <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-[var(--ap-elevated)]">
              <div
                className={cn(
                  'h-full rounded-full transition-all duration-500',
                  budget.singleFileStatus === 'overflow'
                    ? 'bg-rose-500'
                    : budget.singleFileStatus === 'warn'
                      ? 'bg-amber-500'
                      : 'bg-emerald-500',
                )}
                style={{
                  width: `${budget.singleFileBytes !== null ? bytesBarPct : 12}%`,
                }}
              />
              {/* 18 KB warn tick */}
              <div
                className="absolute top-0 bottom-0 w-px bg-amber-400/70"
                style={{ left: '75%' }}
                title="18 KB 预警线"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-[var(--ap-text-muted)]">
              <span>0 B</span>
              <span>L0 建议 ≤ 12 KB</span>
              <span>预警 18 KB</span>
              <span>硬截断 24 KB</span>
            </div>
            {budget.truncatedBytes > 0 && (
              <div className="rounded-md border border-rose-500/30 bg-rose-500/8 px-2.5 py-1 text-[11px] text-rose-700 dark:text-rose-300">
                超预算告警：
                <span className="font-mono font-semibold">
                  {budget.singleFilePath ?? budget.singleFileName}
                </span>{' '}
                超出 24,000 B 硬上限{' '}
                <span className="font-mono font-semibold tabular-nums">
                  +{budget.truncatedBytes.toLocaleString()} B
                </span>
                ，尾部内容将被静默截断。
              </div>
            )}
          </div>

          {/* 20k Tokens Bar */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-[var(--ap-text)]">
                合并常驻规则估算 Token
              </span>
              {budget.totalRuleTokens !== null && budget.tokensRatio !== null ? (
                <span
                  className={cn(
                    'font-mono font-semibold tabular-nums',
                    budget.totalTokensStatus === 'overflow'
                      ? 'text-rose-600 dark:text-rose-400'
                      : budget.totalTokensStatus === 'warn'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-sky-600 dark:text-sky-400',
                  )}
                >
                  {budget.totalTokensIsLowerBound ? '≥ ' : '~'}
                  {budget.totalRuleTokens.toLocaleString()} /{' '}
                  {budget.maxTotalRuleTokens.toLocaleString()} tokens (
                  {budget.tokensRatio}%)
                </span>
              ) : (
                <span className="font-mono font-medium text-emerald-600 dark:text-emerald-400">
                  未触发 20,000 tokens 聚合上限
                </span>
              )}
            </div>
            <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-[var(--ap-elevated)]">
              <div
                className={cn(
                  'h-full rounded-full transition-all duration-500',
                  budget.totalTokensStatus === 'overflow'
                    ? 'bg-rose-500'
                    : budget.totalTokensStatus === 'warn'
                      ? 'bg-amber-500'
                      : budget.totalRuleTokens !== null
                        ? 'bg-sky-500'
                        : 'bg-emerald-500',
                )}
                style={{
                  width: `${budget.totalRuleTokens !== null ? tokensBarPct : 12}%`,
                }}
              />
              <div
                className="absolute top-0 bottom-0 w-px bg-amber-400/70"
                style={{ left: '80%' }}
                title="16k tokens 预警线"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-[var(--ap-text-muted)]">
              <span>0</span>
              <span>L1 paths: 按需拆分</span>
              <span>预警 16k</span>
              <span>硬上限 20k tokens</span>
            </div>
            {budget.overflowTokens > 0 && (
              <div className="rounded-md border border-rose-500/30 bg-rose-500/8 px-2.5 py-1 text-[11px] text-rose-700 dark:text-rose-300">
                超预算告警：常驻规则合计超出 20,000 tokens 预算{' '}
                <span className="font-mono font-semibold tabular-nums">
                  +{budget.overflowTokens.toLocaleString()} tokens
                </span>
                ，请将次要规则拆为 L1 路径条件规则或按需 L2 Skill。
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* Audit Findings Split Explorer */}
      <Card>
        <CardHeader
          title={`配置体检清单（${filteredFindings.length} / ${findings.length}）`}
          subtitle="按严重度与客户端筛选；点击条目查看根因与 CAP 修复方案"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ap-text-muted)]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索断层关键词..."
                  className="h-7 w-44 rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)]/60 pl-7 pr-2 text-xs text-[var(--ap-text)] outline-none focus:border-sky-500"
                />
              </div>
              <select
                value={targetFilter}
                onChange={(e) =>
                  setTargetFilter(
                    e.target.value as 'all' | TargetId | 'cross-target',
                  )
                }
                className="h-7 rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2 text-xs text-[var(--ap-text)] outline-none"
              >
                <option value="all">全部客户端</option>
                {ALL_TARGETS.map((t) => (
                  <option key={t} value={t}>
                    {TARGET_META[t].label}
                  </option>
                ))}
                <option value="cross-target">跨端共用</option>
              </select>
              {severityFilter !== 'all' && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setSeverityFilter('all')}
                >
                  清除筛选
                </Button>
              )}
            </div>
          }
        />

        <div className="grid divide-y divide-[var(--ap-border)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Left List */}
          <div className="max-h-[420px] divide-y divide-[var(--ap-border)] overflow-y-auto lg:col-span-7">
            {filteredFindings.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-[var(--ap-text-muted)]">
                <CheckCircle2 className="mb-2 h-6 w-6 text-emerald-500" />
                当前筛选条件下无匹配体检项
              </div>
            ) : (
              filteredFindings.map((item) => {
                const isSelected = selectedFinding?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    className={cn(
                      'flex w-full flex-col gap-1.5 px-4 py-3 text-left transition-colors cursor-pointer',
                      isSelected
                        ? 'bg-sky-500/8'
                        : 'hover:bg-[var(--ap-elevated)]/50',
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <SeverityBadge severity={item.severity} />
                      <TargetBadge target={item.target} short />
                      <span className="rounded bg-[var(--ap-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ap-text-muted)]">
                        {item.category}
                      </span>
                    </div>
                    <div className="text-xs font-medium text-[var(--ap-text)]">
                      {item.title}
                    </div>
                    {item.path && (
                      <div className="truncate font-mono text-[11px] text-[var(--ap-text-muted)]">
                        {item.path}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>

          {/* Right Detail Inspector */}
          <div className="p-4 lg:col-span-5">
            {selectedFinding ? (
              <div className="space-y-3.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <SeverityBadge severity={selectedFinding.severity} />
                  <TargetBadge target={selectedFinding.target} />
                  <Badge tone="neutral" className="font-mono">
                    {selectedFinding.id}
                  </Badge>
                </div>

                <h4 className="text-sm font-semibold leading-snug text-[var(--ap-text)]">
                  {selectedFinding.title}
                </h4>

                {selectedFinding.path && (
                  <div className="rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)]/50 px-2.5 py-1.5 font-mono text-[11px] text-[var(--ap-text-secondary)] break-all">
                    {selectedFinding.path}
                  </div>
                )}

                <div className="space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ap-text-muted)]">
                    实证详情
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--ap-text-secondary)]">
                    {selectedFinding.detail}
                  </p>
                </div>

                <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/8 p-3">
                  <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    CAP 编译修复建议
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ap-text)]">
                    {selectedFinding.recommendation}
                  </p>
                </div>

                {selectedFinding.evidence && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ap-text-muted)]">
                      结构化证据载荷
                    </div>
                    <pre className="overflow-x-auto rounded-lg border border-[var(--ap-border)] bg-[var(--ap-code-bg)] p-2.5 font-mono text-[11px] text-[var(--ap-text-secondary)]">
                      {JSON.stringify(selectedFinding.evidence, null, 2)}
                    </pre>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => onNavigate('sync')}
                  >
                    前往跨端同步预览
                    <ArrowRight className="h-3 w-3" />
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => onNavigate('ingest')}
                  >
                    去萃取候选规则
                  </Button>
                </div>
              </div>
            ) : (
              <div className="py-12 text-center text-xs text-[var(--ap-text-muted)]">
                选择左侧任意体检项查看详细诊断与建议
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* L1 / L2 / L3 Privacy Boundary & DLP Redaction Preview */}
      <div className="grid gap-4 xl:grid-cols-12">
        {/* Three-Tier Architecture Cards */}
        <Card className="xl:col-span-5">
          <CardHeader
            title="三层资产与隐私隔离边界"
            subtitle="Fail-Closed DLP 五道防线确保公司私有信息零外流"
            icon={<Lock className="h-3.5 w-3.5 text-emerald-500" />}
          />
          <div className="space-y-3 p-4">
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/6 p-3">
              <div className="flex items-center justify-between gap-2">
                <TierBadge tier="L1-public" />
                <span className="font-mono text-[10px] text-[var(--ap-text-muted)]">
                  ~/.agentport/profiles/public/
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--ap-text-secondary)]">
                可同步至个人 Git 仓的通用工程纪律、思维技能与脱敏占位符模板（仅含{' '}
                <code className="font-mono text-[11px] text-[var(--ap-text)]">
                  {'${AGENTPORT_*}'}
                </code>
                ）。落盘前强制过 Fail-Closed DLP 门禁。
              </p>
            </div>

            <div className="rounded-lg border border-amber-500/30 bg-amber-500/6 p-3">
              <div className="flex items-center justify-between gap-2">
                <TierBadge tier="L2-private" />
                <span className="font-mono text-[10px] text-[var(--ap-text-muted)]">
                  ~/.agentport/profiles/private/
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--ap-text-secondary)]">
                物理独立目录，存放内网效率技能、真实值{' '}
                <code className="font-mono text-[11px] text-[var(--ap-text)]">
                  .env.private
                </code>{' '}
                与私有词黑名单{' '}
                <code className="font-mono text-[11px] text-[var(--ap-text)]">
                  dlp-blocklist.local.yaml
                </code>
                ，导出 L1 时物理不可见。
              </p>
            </div>

            <div className="rounded-lg border border-sky-500/30 bg-sky-500/6 p-3">
              <div className="flex items-center justify-between gap-2">
                <TierBadge tier="L3-workspace" />
                <span className="font-mono text-[10px] text-[var(--ap-text-muted)]">
                  {'<workspace>/.codex/'}
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--ap-text-secondary)]">
                团队仓库真源只桥接不拷贝：经{' '}
                <code className="font-mono text-[11px] text-[var(--ap-text)]">
                  skills.json
                </code>{' '}
                与 SHA-256 Manifest 挂载，绝不污染工作区或误删个人未入库文件。
              </p>
            </div>
          </div>
        </Card>

        {/* DLP Before / After Diff Preview */}
        <Card className="xl:col-span-7">
          <CardHeader
            title="DLP 脱敏前后对比预览（五道防线演示）"
            subtitle="高熵密钥 + 绝对主目录 + 云端 ID + 内网 IP + 动态精确值黑名单自动拦截"
            icon={<ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />}
            action={<Badge tone="emerald">Fail-Closed 拦截 5 处</Badge>}
          />
          <div className="space-y-3 p-4">
            <DiffViewer
              before={DEMO_DLP_PREVIEW.before}
              after={DEMO_DLP_PREVIEW.after}
              beforeLabel={DEMO_DLP_PREVIEW.beforeLabel}
              afterLabel={DEMO_DLP_PREVIEW.afterLabel}
              title="DLP 脱敏规则转换对比"
              defaultMode="split"
              theme={theme}
              maxHeightClass="max-h-[240px]"
            />
            <div className="grid gap-1.5 sm:grid-cols-2">
              {DEMO_DLP_PREVIEW.blockedRules.map((rule) => (
                <div
                  key={rule.ruleId}
                  className="flex items-center justify-between gap-2 rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 px-2.5 py-1.5 text-[11px]"
                >
                  <span className="font-mono text-rose-600 dark:text-rose-400">
                    {rule.ruleId}
                  </span>
                  <span className="truncate text-[var(--ap-text-secondary)]">
                    {rule.action}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
