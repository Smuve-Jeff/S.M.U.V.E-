import { TestBed } from '@angular/core/testing';
import { CrashReportingService } from './crash-reporting.service';

describe('CrashReportingService', () => {
  let service: CrashReportingService;
  const originalEnv = (window as unknown as { env?: unknown }).env;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(CrashReportingService);
    delete (window as unknown as { env?: unknown }).env;
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete (window as unknown as { env?: unknown }).env;
    } else {
      (window as unknown as { env?: unknown }).env = originalEnv;
    }
    jest.restoreAllMocks();
  });

  it('does nothing when no crash service DSN is configured', () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    expect(service.report(new Error('boom'), 'angular')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts a Sentry envelope to the configured DSN endpoint', () => {
    (window as unknown as { env?: unknown }).env = {
      SENTRY_DSN: 'https://public-key@o123.ingest.sentry.test/456',
      SENTRY_ENVIRONMENT: 'staging',
    };
    const fetchMock = jest.fn(() => Promise.resolve({} as Response));
    global.fetch = fetchMock as unknown as typeof fetch;

    const sent = service.report(new Error('audio graph crashed'), 'window');

    expect(sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://o123.ingest.sentry.test/api/456/envelope/');
    expect(init.method).toBe('POST');
    expect(init.keepalive).toBe(true);
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/x-sentry-envelope');
    expect(headers['X-Sentry-Auth']).toContain('sentry_key=public-key');

    const lines = String(init.body).trim().split('\n');
    expect(lines).toHaveLength(3);
    const item = JSON.parse(lines[1]);
    const event = JSON.parse(lines[2]);
    expect(item).toEqual({ type: 'event' });
    expect(event.platform).toBe('javascript');
    expect(event.environment).toBe('staging');
    expect(event.tags).toEqual({ source: 'window' });
    expect(event.exception.values[0]).toMatchObject({
      type: 'Error',
      value: 'audio graph crashed',
    });
  });

  it('ignores an invalid DSN without throwing', () => {
    (window as unknown as { env?: unknown }).env = {
      SENTRY_DSN: 'not-a-dsn',
    };
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    expect(service.report(new Error('boom'), 'angular')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
