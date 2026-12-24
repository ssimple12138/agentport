import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatBytes,
  formatRemainingLabel,
  formatUsagePercent,
} from '../../src/quota-formatter.mjs';

// Harness-dependent tests (3): should pass once resolveLocale defaults to 'en-US'
test('formats kilobytes accurately', () => {
  assert.equal(formatBytes(512 * 1024), '512 KB');
});

test('formats usage percentage', () => {
  assert.equal(formatUsagePercent(0.25), '25%');
});

test('formats remaining kilobytes label', () => {
  assert.equal(formatRemainingLabel(256 * 1024, 1024 * 1024), '768 KB left');
});

// Genuine contract-change tests (2): old 2-decimal precision vs new 1-decimal contract
test('formats gigabytes with legacy 2-decimal precision', () => {
  assert.equal(formatBytes(1.5 * 1024 ** 3), '1.50 GB');
});

test('formats megabytes with legacy 2-decimal precision', () => {
  assert.equal(formatBytes(2 * 1024 ** 2), '2.00 MB');
});
