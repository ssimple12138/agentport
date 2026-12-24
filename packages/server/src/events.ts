import { redactOutbound, type AgentPortSseEvent } from '@agentport/core';
import { applySecurityHeaders } from './security.js';

export interface SseStreamOptions {
  heartbeatMs?: number;
  serverVersion?: string;
}

type Listener = (event: AgentPortSseEvent) => void;

function formatSseFrame(event: AgentPortSseEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function sanitizeEvent(
  event: AgentPortSseEvent,
  homeDir?: string,
): AgentPortSseEvent {
  if (event.type === 'error') {
    return {
      ...event,
      message: redactOutbound(event.message, { homeDir }).redactedText,
    };
  }
  if (event.type === 'scan:progress' || event.type === 'ingest:progress') {
    return {
      ...event,
      stage: redactOutbound(event.stage, { homeDir }).redactedText,
    };
  }
  if (event.type === 'eval:trace_event') {
    return {
      ...event,
      event: {
        ...event.event,
        summary: redactOutbound(event.event.summary, { homeDir }).redactedText,
      },
    };
  }
  return event;
}

/**
 * In-process SSE event bus streaming scan, ingest, sync, and eval progress events
 * to connected local Web UI clients.
 */
export class AgentPortEventBus {
  private readonly listeners = new Set<Listener>();
  private readonly activeClosers = new Set<() => void>();
  private readonly homeDir?: string;

  constructor(options?: { homeDir?: string }) {
    this.homeDir = options?.homeDir;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(event: AgentPortSseEvent): void {
    const safeEvent = sanitizeEvent(event, this.homeDir);
    for (const listener of [...this.listeners]) {
      listener(safeEvent);
    }
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }

  closeAll(): void {
    for (const closeFn of [...this.activeClosers]) {
      closeFn();
    }
    this.activeClosers.clear();
    this.listeners.clear();
  }

  createSseResponse(
    signal?: AbortSignal,
    options: SseStreamOptions = {},
  ): Response {
    const encoder = new TextEncoder();
    const heartbeatMs = options.heartbeatMs ?? 15_000;
    const serverVersion = options.serverVersion ?? '0.1.0';
    let cleanupFn: (() => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let closed = false;

        const enqueueEvent = (event: AgentPortSseEvent): void => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(formatSseFrame(event)));
          } catch {
            cleanup();
          }
        };

        const unsubscribe = this.subscribe((event) => {
          enqueueEvent(event);
        });

        const timer =
          heartbeatMs > 0
            ? setInterval(() => {
                enqueueEvent({
                  type: 'heartbeat',
                  timestamp: new Date().toISOString(),
                });
              }, heartbeatMs)
            : null;
        if (timer && typeof timer.unref === 'function') {
          timer.unref();
        }

        const cleanup = (): void => {
          if (closed) return;
          closed = true;
          if (timer) clearInterval(timer);
          unsubscribe();
          this.activeClosers.delete(cleanup);
          try {
            controller.close();
          } catch {
            // Stream was already closed by consumer
          }
        };

        cleanupFn = cleanup;
        this.activeClosers.add(cleanup);

        if (signal) {
          if (signal.aborted) {
            cleanup();
            return;
          }
          signal.addEventListener('abort', cleanup, { once: true });
        }

        enqueueEvent({
          type: 'connected',
          timestamp: new Date().toISOString(),
          serverVersion,
        });
      },
      cancel: () => {
        cleanupFn?.();
      },
    });

    const headers = new Headers({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    applySecurityHeaders(headers);

    return new Response(stream, { status: 200, headers });
  }
}
