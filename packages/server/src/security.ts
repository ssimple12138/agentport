import crypto from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { API_ROUTES } from '@agentport/core';

export const SESSION_COOKIE_NAME = 'agentport_session';
export const BOOTSTRAP_TOKEN_BYTES = 32;
export const SESSION_MAX_AGE_SEC = 12 * 60 * 60;

export const SECURITY_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export interface SecurityContextOptions {
  /** Expected bound TCP port (null until server listens, or explicit in tests). */
  boundPort?: number | null;
  /** Optional explicit bootstrap token (for deterministic testing; defaults to 32 random bytes). */
  bootstrapToken?: string;
  /** Optional explicit loopback origins allowed during Vite dev proxy (default empty). */
  devOrigins?: string[];
}

export interface SecurityContext {
  readonly bootstrapToken: string;
  readonly sessionCookieName: string;
  getBoundPort(): number | null;
  setBoundPort(port: number): void;
  isBootstrapConsumed(): boolean;
  consumeBootstrapToken(candidate: string | undefined): boolean;
  verifySessionCookie(candidate: string | undefined): boolean;
  buildSessionSetCookieHeader(): string;
  getDevOrigins(): ReadonlySet<string>;
}

/**
 * Constant-time string comparison resistant to both content and length timing leaks.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  const hashesMatch = crypto.timingSafeEqual(hashA, hashB);
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return hashesMatch && bufA.length === bufB.length;
}

/**
 * Validates that the bind host is strictly loopback (prevents accidental 0.0.0.0 exposure).
 */
export function assertLoopbackBindHost(host: string): void {
  const normalized = host.trim().toLowerCase();
  if (normalized !== '127.0.0.1' && normalized !== '::1') {
    throw new Error(
      `Refusing to bind local daemon to non-loopback host "${host}". Only "127.0.0.1" (or "::1") is permitted.`,
    );
  }
}

export function createSecurityContext(
  options: SecurityContextOptions = {},
): SecurityContext {
  const bootstrapToken =
    options.bootstrapToken ??
    crypto.randomBytes(BOOTSTRAP_TOKEN_BYTES).toString('hex');
  const sessionToken = crypto.randomBytes(32).toString('hex');
  let boundPort: number | null =
    typeof options.boundPort === 'number' && options.boundPort > 0
      ? options.boundPort
      : null;
  let bootstrapConsumed = false;

  const devOrigins = new Set<string>();
  for (const origin of options.devOrigins ?? []) {
    try {
      const parsed = new URL(origin);
      if (
        parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
      ) {
        devOrigins.add(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed optional dev origin entries rather than widening trust
    }
  }

  return {
    bootstrapToken,
    sessionCookieName: SESSION_COOKIE_NAME,
    getBoundPort(): number | null {
      return boundPort;
    },
    setBoundPort(port: number): void {
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error(`Invalid bound port: ${port}`);
      }
      boundPort = port;
    },
    isBootstrapConsumed(): boolean {
      return bootstrapConsumed;
    },
    consumeBootstrapToken(candidate: string | undefined): boolean {
      if (bootstrapConsumed || !candidate) {
        return false;
      }
      const matched = constantTimeEqual(candidate, bootstrapToken);
      if (!matched) {
        return false;
      }
      // Single-use: invalidate immediately on first valid exchange
      bootstrapConsumed = true;
      return true;
    },
    verifySessionCookie(candidate: string | undefined): boolean {
      if (!candidate) return false;
      return constantTimeEqual(candidate, sessionToken);
    },
    buildSessionSetCookieHeader(): string {
      return `${SESSION_COOKIE_NAME}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_SEC}`;
    },
    getDevOrigins(): ReadonlySet<string> {
      return devOrigins;
    },
  };
}

/**
 * Applies mandatory defense-in-depth HTTP response headers to every response.
 */
export function applySecurityHeaders(headers: Headers): void {
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Content-Security-Policy', SECURITY_CSP);
}

/**
 * Validates HTTP `Host` header against exact `127.0.0.1:<port>` or `localhost:<port>`
 * to block DNS Rebinding attacks targeting the local daemon.
 */
export function isValidLocalHostHeader(
  hostHeader: string | undefined,
  boundPort: number | null,
): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.trim().toLowerCase();
  if (!normalized || /\s/.test(normalized)) return false;

  if (boundPort !== null) {
    return (
      normalized === `127.0.0.1:${boundPort}` ||
      normalized === `localhost:${boundPort}` ||
      normalized === `[::1]:${boundPort}`
    );
  }

  // When running in unit-test fetch mode without a bound TCP socket,
  // still strictly require loopback hostname and valid optional port.
  const match = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/.exec(
    normalized,
  );
  if (!match) return false;
  if (match[2]) {
    const portNum = Number(match[2]);
    return Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
  }
  return true;
}

/**
 * Validates HTTP `Origin` header when present: rejects `Origin: null` and any
 * non-matching scheme/host/port to block cross-site requests to localhost.
 */
export function isValidLocalOriginHeader(
  originHeader: string | undefined,
  boundPort: number | null,
  devOrigins: ReadonlySet<string>,
): boolean {
  if (originHeader === undefined || originHeader === '') {
    return true;
  }
  const trimmed = originHeader.trim();
  if (trimmed.toLowerCase() === 'null') {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:') {
    return false;
  }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    return false;
  }

  const normalizedOrigin = parsed.origin.toLowerCase();
  if (devOrigins.has(normalizedOrigin)) {
    return true;
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
    return false;
  }

  if (boundPort !== null) {
    return parsed.port === String(boundPort);
  }

  return true;
}

function forbiddenJson(c: Context, code: string, message: string): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  applySecurityHeaders(headers);
  return new Response(
    JSON.stringify({
      error: 'Forbidden',
      code,
      message,
    }),
    { status: 403, headers },
  );
}

/**
 * Global security hardening middleware:
 * 1. Always attaches Referrer-Policy, X-Content-Type-Options, X-Frame-Options, and strict CSP.
 * 2. Strictly validates Host (blocks DNS Rebinding).
 * 3. Strictly validates Origin & Sec-Fetch-Site (blocks cross-origin / CSRF).
 * 4. Enforces valid HttpOnly session cookie on ALL `/api/*` endpoints.
 */
export function createSecurityMiddleware(
  security: SecurityContext,
): MiddlewareHandler {
  return async (c, next) => {
    const boundPort = security.getBoundPort();

    // 1. Validate Host header (fall back to request URL host ONLY if fetch() omitted explicit Host header)
    const explicitHost = c.req.header('host');
    let effectiveHost = explicitHost;
    if (!effectiveHost) {
      try {
        effectiveHost = new URL(c.req.url).host;
      } catch {
        effectiveHost = undefined;
      }
    }

    if (!isValidLocalHostHeader(effectiveHost, boundPort)) {
      return forbiddenJson(
        c,
        'INVALID_HOST',
        'Host header rejected by local daemon DNS Rebinding guard.',
      );
    }

    // 2. Validate Origin header when present
    const originHeader = c.req.header('origin');
    if (
      !isValidLocalOriginHeader(
        originHeader,
        boundPort,
        security.getDevOrigins(),
      )
    ) {
      return forbiddenJson(
        c,
        'INVALID_ORIGIN',
        'Origin header rejected by local daemon CORS/CSRF guard.',
      );
    }

    // 3. Defense-in-depth Sec-Fetch-Site guard
    const fetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
    if (fetchSite === 'cross-site') {
      return forbiddenJson(
        c,
        'CROSS_SITE_BLOCKED',
        'Cross-site requests to the local daemon are forbidden.',
      );
    }

    // 4. Require valid session cookie on ALL /api/* endpoints
    const pathname = c.req.path;
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const cookieVal = getCookie(c, security.sessionCookieName);
      if (!security.verifySessionCookie(cookieVal)) {
        return forbiddenJson(
          c,
          'SESSION_REQUIRED',
          `Valid ${security.sessionCookieName} cookie required. Exchange one-time token at ${API_ROUTES.authExchange}.`,
        );
      }
    }

    await next();

    // Always attach global security headers to every downstream response
    applySecurityHeaders(c.res.headers);
  };
}

/**
 * Handler for `GET /auth/exchange?token=...`:
 * Validates one-time 32-byte cryptographic token in constant time,
 * invalidates it immediately (anti-replay), sets HttpOnly SameSite=Strict session cookie,
 * and responds with HTTP 302 Location: / to strip token from browser URL & history.
 */
export function handleAuthExchange(
  c: Context,
  security: SecurityContext,
): Response {
  const token = c.req.query('token');
  if (!security.consumeBootstrapToken(token)) {
    return forbiddenJson(
      c,
      'INVALID_OR_USED_TOKEN',
      'Bootstrap token is missing, invalid, or has already been consumed.',
    );
  }

  const headers = new Headers({
    Location: '/',
    'Set-Cookie': security.buildSessionSetCookieHeader(),
    'Cache-Control': 'no-store',
  });
  applySecurityHeaders(headers);

  return new Response(null, {
    status: 302,
    headers,
  });
}
