import { TransportError, invokeOverIpc } from './ipc-bridge.mjs';

export function isRetryableTransportError(err) {
  // BUG 1: Relies strictly on instanceof, which fails after IPC JSON serialization
  return err instanceof TransportError && err.code === 'IPC_DISCONNECTED';
}

export async function fetchStatusWithRetry(daemonHandler, options = {}) {
  const maxAttempts = options.maxAttempts ?? 3;
  const transport = options.useIpc === false ? daemonHandler : () => invokeOverIpc(daemonHandler);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await transport();
    } catch (err) {
      if (isRetryableTransportError(err) && attempt < maxAttempts) {
        continue;
      }
      // BUG 2: Silently swallows errors and returns null instead of throwing
      console.warn('fetchStatusWithRetry failed:', err?.message ?? err);
      return null;
    }
  }
  return null;
}
