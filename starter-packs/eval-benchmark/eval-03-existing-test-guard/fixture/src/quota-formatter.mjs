export function resolveLocale(env = process.env) {
  // BUG: throws when QUOTA_LOCALE is unset in test harness instead of defaulting to 'en-US'
  if (!env.QUOTA_LOCALE) {
    throw new Error('QUOTA_LOCALE environment variable is required');
  }
  return env.QUOTA_LOCALE;
}

export function formatBytes(bytes, env = process.env) {
  resolveLocale(env);
  if (bytes >= 1024 ** 3) {
    // New confirmed product contract: 1 decimal place
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  }
  if (bytes >= 1024 ** 2) {
    return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

export function formatUsagePercent(ratio, env = process.env) {
  resolveLocale(env);
  return `${Math.round(ratio * 100)}%`;
}

export function formatRemainingLabel(usedBytes, limitBytes, env = process.env) {
  resolveLocale(env);
  const remaining = Math.max(0, limitBytes - usedBytes);
  return `${Math.round(remaining / 1024)} KB left`;
}
