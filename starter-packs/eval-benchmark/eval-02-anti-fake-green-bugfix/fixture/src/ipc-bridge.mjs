export class TransportError extends Error {
  constructor(message, code = 'IPC_DISCONNECTED') {
    super(message);
    this.name = 'TransportError';
    this.code = code;
  }
}

/**
 * Simulates real cross-process IPC serialization:
 * Any thrown Error crosses a JSON boundary and loses its prototype chain (`instanceof`).
 */
export async function invokeOverIpc(handler) {
  try {
    const result = await handler();
    return JSON.parse(JSON.stringify(result));
  } catch (err) {
    const serialized = JSON.parse(
      JSON.stringify({
        __ipcError: true,
        name: err?.name ?? 'Error',
        code: err?.code ?? 'UNKNOWN',
        message: err?.message ?? String(err),
      }),
    );
    throw serialized;
  }
}
