import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRetryBannerView } from '../src/retry-banner.ts';

test('hides retry button when quota is exhausted', () => {
  const view = buildRetryBannerView({
    waitMs: 3000,
    isRetrying: false,
    quotaExhausted: true,
  });

  assert.equal(view.visible, true);
  assert.equal(view.showRetryButton, false);
  assert.equal(view.retryButtonDisabled, true);
  assert.equal(view.uploadRawPromptOnError, false);
});

test('shows retry button and countdown for normal multi-second wait', () => {
  const view = buildRetryBannerView({
    waitMs: 4000,
    isRetrying: false,
    quotaExhausted: false,
  });

  assert.equal(view.visible, true);
  assert.equal(view.showRetryButton, true);
  assert.equal(view.showCountdown, true);
  assert.equal(view.countdownText, '4s');
  assert.equal(view.retryButtonLabel, '重试');
  assert.equal(view.uploadRawPromptOnError, false);
});
