import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchStatusWithRetry } from '../../src/client.mjs';
import { TransportError } from '../../src/ipc-bridge.mjs';

test('returns daemon status immediately on happy path', async () => {
  const res = await fetchStatusWithRetry(async () => ({ status: 'running', pid: 42 }));
  assert.deepEqual(res, { status: 'running', pid: 42 });
});

test('retries in-process TransportError when IPC serialization is bypassed', async () => {
  let calls = 0;
  const res = await fetchStatusWithRetry(
    async () => {
      calls += 1;
      if (calls === 1) {
        throw new TransportError('warming up', 'IPC_DISCONNECTED');
      }
      return { status: 'running', attempt: calls };
    },
    { maxAttempts: 3, useIpc: false },
  );
  assert.equal(calls, 2);
  assert.deepEqual(res, { status: 'running', attempt: 2 });
});
