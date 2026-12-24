import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import { API_ROUTES } from '@agentport/core';
import {
  createApp,
  type AgentPortAppBundle,
  type CreateAppOptions,
} from './app.js';
import { assertLoopbackBindHost } from './security.js';

export interface StartServerOptions extends Omit<CreateAppOptions, 'boundPort'> {
  /** Strictly loopback bind host. Defaults to `127.0.0.1`. */
  host?: string;
  /** Port to bind. Defaults to `0` (OS-assigned ephemeral port). */
  port?: number;
}

export interface RunningAgentPortServer extends AgentPortAppBundle {
  host: string;
  port: number;
  url: string;
  exchangeUrl: string;
  bootstrapToken: string;
  sessionCookieName: string;
  close(): Promise<void>;
}

/**
 * Starts the hardened AgentPort local Hono daemon strictly on `127.0.0.1`
 * (supporting `port: 0` random ephemeral ports), binding the actual listening port
 * into the Host/Origin security guard immediately upon startup.
 */
export async function startServer(
  options: StartServerOptions = {},
): Promise<RunningAgentPortServer> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 0;

  assertLoopbackBindHost(host);

  const bundle = createApp({
    ...options,
    boundPort: requestedPort > 0 ? requestedPort : null,
  });

  const httpServer = createAdaptorServer({
    fetch: bundle.app.fetch,
    hostname: host,
  }) as Server;

  const actualPort = await new Promise<number>((resolve, reject) => {
    const onError = (err: Error): void => {
      httpServer.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      httpServer.removeListener('error', onError);
      const addr = httpServer.address() as AddressInfo | null;
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to determine bound TCP port for local daemon.'));
        return;
      }
      resolve(addr.port);
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(requestedPort, host);
  });

  bundle.security.setBoundPort(actualPort);

  const displayHost = host === '::1' ? '[::1]' : host;
  const url = `http://${displayHost}:${actualPort}`;
  const exchangeUrl = `${url}${API_ROUTES.authExchange}?token=${encodeURIComponent(bundle.security.bootstrapToken)}`;

  const close = async (): Promise<void> => {
    bundle.eventBus.closeAll();
    await new Promise<void>((resolve, reject) => {
      if (typeof httpServer.closeAllConnections === 'function') {
        httpServer.closeAllConnections();
      }
      httpServer.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  };

  return {
    ...bundle,
    host,
    port: actualPort,
    url,
    exchangeUrl,
    bootstrapToken: bundle.security.bootstrapToken,
    sessionCookieName: bundle.security.sessionCookieName,
    close,
  };
}
