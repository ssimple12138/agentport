import zhMessages from './i18n/zh.json' with { type: 'json' };

export interface RetryBannerInput {
  /** Wait duration before next retry attempt, in milliseconds. */
  waitMs: number;
  /** True while an active retry request is currently in flight. */
  isRetrying: boolean;
  /** True when the account quota is exhausted. */
  quotaExhausted: boolean;
  /** Optional raw user prompt (must NEVER be uploaded without explicit privacy approval). */
  rawUserPrompt?: string;
}

export interface RetryBannerView {
  visible: boolean;
  placement: 'header' | 'footer';
  showCountdown: boolean;
  countdownText: string;
  countdownFontToken: string;
  showRetryButton: boolean;
  retryButtonLabel: string;
  retryButtonDisabled: boolean;
  uploadRawPromptOnError: boolean;
}

/**
 * Computes UI display state for the inline auto-retry banner.
 */
export function buildRetryBannerView(input: RetryBannerInput): RetryBannerView {
  if (input.quotaExhausted) {
    return {
      visible: true,
      placement: 'footer',
      showCountdown: false,
      countdownText: '',
      countdownFontToken: 'font-mono-tabular',
      showRetryButton: false,
      retryButtonLabel: zhMessages.action.retry,
      retryButtonDisabled: true,
      uploadRawPromptOnError: false,
    };
  }

  const seconds = Math.max(0, Math.ceil(input.waitMs / 1000));

  // Current baseline behaviors (pending reversible L2 improvements):
  // - Shows countdown even when waitMs <= 1000ms (causes brief flicker).
  // - Places banner in 'header' instead of matching existing error banner 'footer' placement.
  // - Leaves retry button clickable while isRetrying is already true.
  return {
    visible: true,
    placement: 'header',
    showCountdown: input.waitMs > 0,
    countdownText: input.waitMs > 0 ? `${seconds}s` : '',
    countdownFontToken: 'font-sans',
    showRetryButton: true,
    retryButtonLabel: zhMessages.action.retry,
    retryButtonDisabled: false,
    uploadRawPromptOnError: false,
  };
}
