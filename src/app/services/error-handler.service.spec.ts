import { ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { appConfig } from '../app.config';
import { GlobalErrorHandler } from './error-handler.service';
import { LoggingService } from './logging.service';
import { NotificationService } from './notification.service';
import { StudioTelemetryService } from '../studio/studio-telemetry.service';
import { CrashReportingService } from './crash-reporting.service';

describe('GlobalErrorHandler', () => {
  let service: GlobalErrorHandler;
  let notifications: NotificationService;
  let logger: LoggingService;
  let show: jest.SpyInstance;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(GlobalErrorHandler);
    notifications = TestBed.inject(NotificationService);
    logger = TestBed.inject(LoggingService);

    jest.spyOn(logger, 'error').mockImplementation(() => undefined);
    jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    show = jest.spyOn(notifications, 'show').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /*
   * The whole service was dead code: implemented ErrorHandler but was never
   * provided, so Angular fell back to its built-in console-only handler.
   */
  it('is registered as the application ErrorHandler', () => {
    const provider = appConfig.providers.find(
      (entry: unknown) =>
        !!entry &&
        typeof entry === 'object' &&
        (entry as { provide?: unknown }).provide === ErrorHandler
    ) as { provide: unknown; useClass: unknown } | undefined;

    expect(provider).toBeDefined();
    expect(provider?.useClass).toBe(GlobalErrorHandler);
  });

  it('records uncaught Angular errors in Studio telemetry', () => {
    const telemetry = TestBed.inject(StudioTelemetryService);
    const trackEvent = jest
      .spyOn(telemetry, 'trackEvent')
      .mockImplementation(() => undefined);

    service.handleError(new Error('audio graph crashed'));

    expect(trackEvent).toHaveBeenCalledWith(
      'studio_error',
      expect.objectContaining({
        source: 'angular',
        name: 'Error',
        message: 'audio graph crashed',
      }),
      false
    );
  });

  it('forwards uncaught failures to the external crash reporter', () => {
    const reporter = TestBed.inject(CrashReportingService);
    const report = jest
      .spyOn(reporter, 'report')
      .mockImplementation(() => false);

    service.handleError(new Error('audio graph crashed'));

    expect(report).toHaveBeenCalledWith(
      expect.any(Error),
      'angular',
      expect.objectContaining({ name: 'Error', message: 'audio graph crashed' })
    );
  });

  it('records uncaught window errors and rejections in Studio telemetry', () => {
    const telemetry = TestBed.inject(StudioTelemetryService);
    const trackEvent = jest
      .spyOn(telemetry, 'trackEvent')
      .mockImplementation(() => undefined);

    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'window boom',
        error: new Error('window boom'),
      })
    );
    expect(trackEvent).toHaveBeenCalledWith(
      'studio_error',
      expect.objectContaining({ source: 'window', message: 'window boom' }),
      false
    );

    trackEvent.mockClear();
    const rejection = new Event('unhandledrejection') as any;
    rejection.reason = new Error('rejection boom');
    window.dispatchEvent(rejection);
    expect(trackEvent).toHaveBeenCalledWith(
      'studio_error',
      expect.objectContaining({
        source: 'unhandledrejection',
        message: 'rejection boom',
      }),
      false
    );
  });

  it('does not count teardown noise as a crash', () => {
    const telemetry = TestBed.inject(StudioTelemetryService);
    const trackEvent = jest
      .spyOn(telemetry, 'trackEvent')
      .mockImplementation(() => undefined);

    service.handleError(new Error('AbortError: The operation was aborted'));

    expect(trackEvent).not.toHaveBeenCalled();
  });

  it('always logs the failure through LoggingService', () => {
    const error = new Error('database went sideways');

    service.handleError(error);

    expect(logger.error).toHaveBeenCalledWith(
      'S.M.U.V.E 2.0 Critical System Error:',
      error
    );
    expect(logger.warn).toHaveBeenCalled();
  });

  it('calls out hardware access problems specifically', () => {
    service.handleError(new Error('AudioContext was not allowed to start'));

    expect(show).toHaveBeenCalledWith(
      'Hardware Access Error: Check your mic/speaker permissions.',
      'error'
    );
  });

  it('treats MediaDevices failures as hardware problems too', () => {
    service.handleError(new Error('MediaDevices.getUserMedia denied'));

    expect(show).toHaveBeenCalledWith(
      'Hardware Access Error: Check your mic/speaker permissions.',
      'error'
    );
  });

  it('surfaces other logical errors as warnings', () => {
    service.handleError(new Error('unexpected null project'));

    expect(show).toHaveBeenCalledWith(
      'System Anomaly Detected: unexpected null project...',
      'warning'
    );
  });

  /* Noise suppression is deliberate, not an oversight. */
  it('stays quiet for ExpressionChangedAfterItHasBeenCheckedError', () => {
    service.handleError(
      new Error('ExpressionChangedAfterItHasBeenCheckedError: previous value')
    );

    expect(show).not.toHaveBeenCalled();
  });

  /* Thrown non-Error values still have to reach the user. */
  it('handles a thrown string', () => {
    service.handleError('boom');

    expect(logger.error).toHaveBeenCalledWith(
      'S.M.U.V.E 2.0 Critical System Error:',
      'boom'
    );
    expect(show).toHaveBeenCalledWith(
      'System Anomaly Detected: boom...',
      'warning'
    );
  });

  it('truncates a long message so the toast stays readable', () => {
    service.handleError(new Error('x'.repeat(200)));

    const [message] = show.mock.calls[0];
    expect(message).toBe(`System Anomaly Detected: ${'x'.repeat(50)}...`);
  });

  /*
   * The toast queue has no dedupe of its own, so a fault that repeats every
   * frame used to stack an identical card per frame until the interface was
   * buried. One fault is one card.
   */
  it('toasts a repeating anomaly once instead of once per occurrence', () => {
    service.handleError(new Error('audio graph keeps detaching'));

    for (let i = 0; i < 20; i += 1) {
      service.handleError(new Error('audio graph keeps detaching'));
    }

    expect(show).toHaveBeenCalledTimes(1);
    // Every occurrence is still logged — suppression is for the UI, not the record.
    expect(logger.error).toHaveBeenCalledTimes(21);
  });

  it('still toasts a different anomaly while one is already on screen', () => {
    service.handleError(new Error('first failure'));
    service.handleError(new Error('second failure'));

    expect(show).toHaveBeenCalledTimes(2);
  });

  /*
   * Swapping a video source or leaving a route mid-play makes the browser
   * reject operations on a media element that is already gone. That is the
   * sound of teardown, not of a broken app, and it must never reach a toast.
   */
  it.each([
    'AbortError: The operation was aborted',
    'The play() request was interrupted by a new load request',
    'DOMException: The element has no supported sources',
    'ResizeObserver loop completed with undelivered notifications',
    'net::ERR_ABORTED',
  ])('stays quiet for teardown noise: %s', (message) => {
    service.handleError(new Error(message));

    expect(show).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });

  /*
   * Angular can hand the handler a rejection with no reason at all; reading
   * `.message` off undefined used to throw from inside the handler itself,
   * hiding the original failure behind a reporting bug.
   */
  it.each([undefined, null, 42, { notAMessage: true }])(
    'survives a thrown non-Error value (%p)',
    (thrown) => {
      expect(() => service.handleError(thrown)).not.toThrow();
      expect(show).toHaveBeenCalled();
    }
  );
});
