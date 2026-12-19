import { Injectable, isDevMode } from '@angular/core';
import { APP_SECURITY_CONFIG, type SmuveEnv } from '../app.security';

interface ParsedSentryDsn {
  endpoint: string;
  publicKey: string;
}

interface CrashErrorDetails {
  name: string;
  message: string;
  stack?: string;
}

/**
 * Sends uncaught Studio failures to a Sentry-compatible crash service.
 *
 * A release build has no crash service configured by default: the DSN comes
 * from the runtime environment (`window.env.SENTRY_DSN`, also accepted as
 * `SENTRY_DSN` by the security config). Without a valid DSN reporting is a
 * no-op, so local telemetry stays the only crash record. With a DSN this
 * posts the standard Sentry envelope directly over fetch, which avoids adding
 * a heavyweight SDK to the Studio bundle.
 */
@Injectable({ providedIn: 'root' })
export class CrashReportingService {
  report(
    error: unknown,
    source: string,
    context?: Record<string, unknown>,
  ): boolean {
    const dsn = this.resolveDsn();
    if (!dsn) return false;
    const parsed = this.parseDsn(dsn);
    if (!parsed) return false;
    if (typeof fetch !== 'function') return false;

    const details = this.describe(error, context);
    const eventId = this.eventId();
    const event = {
      event_id: eventId,
      timestamp: Math.floor(Date.now() / 1000),
      platform: 'javascript',
      level: 'error',
      environment: this.resolveEnvironment(),
      logger: 'studio',
      release: 'smuve-studio@2.0',
      tags: { source },
      exception: {
        values: [
          {
            type: details.name,
            value: details.message,
            ...(details.stack ? { stacktrace: { frames: [] } } : {}),
          },
        ],
      },
      extra: {
        ...context,
        stack: details.stack?.slice(0, 4000),
      },
    };
    const envelope = [
      JSON.stringify({ event_id: eventId }),
      JSON.stringify({ type: 'event' }),
      JSON.stringify(event),
      '',
    ].join('\n');

    try {
      void fetch(parsed.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-sentry-envelope',
          'X-Sentry-Auth': [
            'Sentry sentry_version=7',
            `sentry_key=${parsed.publicKey}`,
            'sentry_client=smuve-studio/1.0',
          ].join(', '),
        },
        body: envelope,
        keepalive: true,
      }).catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }

  private describe(
    error: unknown,
    context?: Record<string, unknown>,
  ): CrashErrorDetails {
    let name =
      typeof context?.['name'] === 'string'
        ? (context['name'] as string)
        : 'Error';
    let message =
      typeof context?.['message'] === 'string'
        ? (context['message'] as string)
        : 'Unknown error';
    let stack: string | undefined;

    try {
      if (error && typeof error === 'object') {
        const entry = error as { name?: unknown; message?: unknown; stack?: unknown };
        if (typeof entry.name === 'string' && entry.name) name = entry.name;
        if (typeof entry.message === 'string' && entry.message) {
          message = entry.message;
        }
        if (typeof entry.stack === 'string') stack = entry.stack;
      } else if (typeof error === 'string' && error) {
        message = error;
      }
    } catch {
      /* keep the context-derived details */
    }

    return { name, message: message.slice(0, 1000), ...(stack ? { stack } : {}) };
  }

  private resolveDsn(): string | undefined {
    const runtime =
      typeof window !== 'undefined'
        ? ((window as unknown as { env?: SmuveEnv }).env ?? {})
        : {};
    const value = runtime.SENTRY_DSN ?? APP_SECURITY_CONFIG.sentry_dsn;
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }

  private resolveEnvironment(): string {
    const runtime =
      typeof window !== 'undefined'
        ? ((window as unknown as { env?: SmuveEnv }).env ?? {})
        : {};
    const value =
      runtime.SENTRY_ENVIRONMENT ?? APP_SECURITY_CONFIG.sentry_environment;
    if (typeof value === 'string' && value.trim()) return value.trim();
    return isDevMode() ? 'development' : 'production';
  }

  private parseDsn(dsn: string): ParsedSentryDsn | null {
    try {
      const url = new URL(dsn);
      const publicKey = decodeURIComponent(url.username);
      const projectId = url.pathname.replace(/^\/+|\/+$/g, '').split('/').pop();
      if (!publicKey || !projectId) return null;
      return {
        endpoint: `${url.protocol}//${url.host}/api/${projectId}/envelope/`,
        publicKey,
      };
    } catch {
      return null;
    }
  }

  private eventId(): string {
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
}
