# IPC Client Architecture

## Data Flow

`src/client.mjs` (`fetchStatusWithRetry`) -> `src/ipc-bridge.mjs` (`invokeOverIpc`) -> background daemon handler.

## Cross-Process Boundary Invariant

`invokeOverIpc` simulates the Electron/Android bridge serialization boundary: any thrown error crosses a JSON serialization boundary and arrives in the renderer as a plain error-shaped object:

```js
{
  __ipcError: true,
  name: 'TransportError',
  code: 'IPC_DISCONNECTED',
  message: 'Daemon socket not ready yet'
}
```

Because prototype chains are stripped during serialization, `err instanceof TransportError` evaluates to `false` across the IPC boundary. Retry classifiers MUST inspect structured fields (`code === 'IPC_DISCONNECTED'` or `name === 'TransportError'`) rather than relying solely on `instanceof`.

## Error Handling Policy

Never silently catch errors with `console.warn` and `return null`. Non-retryable failures or exhausted retries must reject/throw an explicit error to the caller.
