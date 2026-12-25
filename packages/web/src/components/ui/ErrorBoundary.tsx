import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Compass, RotateCcw } from 'lucide-react';
import type { WorkbenchViewId } from '../../lib/types';
import { Button } from './Button';

const VIEW_LABELS: Record<WorkbenchViewId, string> = {
  scan: '资产扫描',
  ingest: '习惯萃取',
  sync: '跨端同步',
  eval: '效果评测',
  trace: '轨迹诊断',
};

const ALL_VIEWS: readonly WorkbenchViewId[] = [
  'scan',
  'ingest',
  'sync',
  'eval',
  'trace',
];

interface ViewErrorBoundaryProps {
  activeView: WorkbenchViewId;
  onSwitchView: (view: WorkbenchViewId) => void;
  children: ReactNode;
}

interface ViewErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string | null;
}

export class ViewErrorBoundary extends Component<
  ViewErrorBoundaryProps,
  ViewErrorBoundaryState
> {
  state: ViewErrorBoundaryState = {
    hasError: false,
    error: null,
    componentStack: null,
  };

  static getDerivedStateFromError(error: Error): Partial<ViewErrorBoundaryState> {
    return {
      hasError: true,
      error,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Explicit error state capture for React render failures
    this.setState({
      hasError: true,
      error,
      componentStack: info.componentStack ?? null,
    });
  }

  componentDidUpdate(prevProps: ViewErrorBoundaryProps): void {
    if (prevProps.activeView !== this.props.activeView && this.state.hasError) {
      this.setState({
        hasError: false,
        error: null,
        componentStack: null,
      });
    }
  }

  private handleRetry = (): void => {
    this.setState({
      hasError: false,
      error: null,
      componentStack: null,
    });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { activeView, onSwitchView } = this.props;
    const errorMessage =
      this.state.error?.message || '视图组件渲染过程中发生未预期错误';
    const otherViews = ALL_VIEWS.filter((v) => v !== activeView);

    return (
      <div className="mx-auto max-w-2xl py-8">
        <div className="overflow-hidden rounded-xl border border-rose-500/40 bg-[var(--ap-surface)] shadow-sm">
          <div className="flex items-start gap-3 border-b border-[var(--ap-border)] bg-rose-500/8 px-5 py-4">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-rose-500/35 bg-rose-500/15 text-rose-600 dark:text-rose-400">
              <AlertTriangle className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-[var(--ap-text)]">
                「{VIEW_LABELS[activeView]}」视图渲染异常
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ap-text-secondary)]">
                当前工作台视图遇到前端运行时错误，已由错误边界安全隔离，不会影响其他视图或本机配置数据。
              </p>
            </div>
          </div>

          <div className="space-y-4 p-5">
            <div className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-code-bg)] p-3 font-mono text-xs text-rose-700 dark:text-rose-300 break-words">
              {errorMessage}
            </div>

            {this.state.componentStack && (
              <details className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 px-3 py-2 text-xs">
                <summary className="cursor-pointer select-none font-medium text-[var(--ap-text-secondary)]">
                  查看组件栈详情
                </summary>
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-[var(--ap-text-muted)]">
                  {this.state.componentStack.trim()}
                </pre>
              </details>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                variant="primary"
                size="sm"
                icon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={this.handleRetry}
              >
                重试当前视图
              </Button>
              <span className="mx-1 text-xs text-[var(--ap-text-muted)]">
                或切换至：
              </span>
              {otherViews.map((view) => (
                <Button
                  key={view}
                  variant="secondary"
                  size="sm"
                  icon={<Compass className="h-3.5 w-3.5" />}
                  onClick={() => onSwitchView(view)}
                >
                  {VIEW_LABELS[view]}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }
}
