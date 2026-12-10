import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SERVER_URL } from './server-url';
import { GIVE_UP_AFTER_MS, STARTED_AT_TIMEOUT_MS, ServerWakeService, WAKE_STATUSES } from './server-wake';

const HEALTH_URL = 'https://server.test/health';
const HEALTHY = { status: 'ok', uptime: 1 };

let service: ServerWakeService;
let http: HttpTestingController;

beforeEach(() => {
  vi.useFakeTimers();
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: SERVER_URL, useValue: 'https://server.test' },
    ],
  });
  service = TestBed.inject(ServerWakeService);
  http = TestBed.inject(HttpTestingController);
});

afterEach(() => {
  http.verify();
  vi.useRealTimers();
});

/** What a browser sees while Render serves its loading page: no CORS headers, so the request fails. */
function failAsWaking(): void {
  http.expectOne(HEALTH_URL).error(new ProgressEvent('error'), { status: 0 });
}

/** What a browser sees when the server refuses the page's origin: a 403 it may read, with the origin policy's body. */
const ORIGIN_REFUSAL = { statusCode: 403, error: 'Forbidden', message: 'Origin not allowed' };

// Written out on purpose (ADR-0043): renaming a key is a refactor, changing a value is not.
describe('WAKE_STATUSES', () => {
  it('pins the values', () => {
    expect(Object.values(WAKE_STATUSES)).toEqual(['idle', 'waking', 'awake', 'unreachable', 'origin-refused']);
  });
});

describe('ServerWakeService', () => {
  it('reports awake as soon as /health answers', async () => {
    const isAwake = service.wake();
    expect(service.status()).toBe(WAKE_STATUSES.WAKING);

    http.expectOne(HEALTH_URL).flush(HEALTHY);

    await expect(isAwake).resolves.toBe(true);
    expect(service.status()).toBe(WAKE_STATUSES.AWAKE);
  });

  it('treats failed, non-JSON and unexpected responses as still waking', async () => {
    const isAwake = service.wake();

    failAsWaking();
    await vi.advanceTimersToNextTimerAsync();
    http.expectOne(HEALTH_URL).flush('<!doctype html><title>Service waking up</title>');
    await vi.advanceTimersToNextTimerAsync();
    http.expectOne(HEALTH_URL).flush({ status: 'starting' });
    await vi.advanceTimersToNextTimerAsync();
    expect(service.status()).toBe(WAKE_STATUSES.WAKING);
    http.expectOne(HEALTH_URL).flush(HEALTHY);

    await expect(isAwake).resolves.toBe(true);
  });

  describe('a refused origin (ADR-0145)', () => {
    it('stops at the first /health answer that refuses it, without waiting for the cold start to time out', async () => {
      const isAwake = service.wake();

      http.expectOne(HEALTH_URL).flush(ORIGIN_REFUSAL, { status: 403, statusText: 'Forbidden' });

      await expect(isAwake).resolves.toBe(false);
      expect(service.status()).toBe(WAKE_STATUSES.ORIGIN_REFUSED);
      await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS);
      http.expectNone(HEALTH_URL);
      expect(service.status()).toBe(WAKE_STATUSES.ORIGIN_REFUSED);
    });

    it('is told from a cold start that has failed before, and polls again when forced', async () => {
      const first = service.wake();
      failAsWaking();
      await vi.advanceTimersToNextTimerAsync();
      expect(service.status()).toBe(WAKE_STATUSES.WAKING);
      http.expectOne(HEALTH_URL).flush(ORIGIN_REFUSAL, { status: 403, statusText: 'Forbidden' });
      await expect(first).resolves.toBe(false);

      const retried = service.wake({ isForced: true });
      expect(service.status()).toBe(WAKE_STATUSES.WAKING);
      http.expectOne(HEALTH_URL).flush(HEALTHY);

      await expect(retried).resolves.toBe(true);
      expect(service.status()).toBe(WAKE_STATUSES.AWAKE);
    });

    it.each([
      ['a 403 with another body', '<html>Forbidden</html>', 403],
      ['a 403 whose JSON is not the origin policy’s', { error: 'blocked' }, 403],
      ['a 502 from a proxy', ORIGIN_REFUSAL, 502],
      ['a 404', { statusCode: 404 }, 404],
    ])('keeps waking on %s', async (_label, body, status) => {
      const isAwake = service.wake();

      http.expectOne(HEALTH_URL).flush(body, { status, statusText: 'No' });
      await vi.advanceTimersToNextTimerAsync();

      expect(service.status()).toBe(WAKE_STATUSES.WAKING);
      http.expectOne(HEALTH_URL).flush(HEALTHY);
      await expect(isAwake).resolves.toBe(true);
    });
  });

  it('backs off exponentially, capped at 5 s between attempts', async () => {
    const start = Date.now();
    void service.wake();

    const attemptsAt: number[] = [];
    for (let attempt = 0; attempt < 7; attempt++) {
      if (attempt > 0) {
        await vi.advanceTimersToNextTimerAsync();
      }
      attemptsAt.push(Date.now() - start);
      failAsWaking();
    }

    expect(attemptsAt).toEqual([0, 500, 1_500, 3_500, 7_500, 12_500, 17_500]);
  });

  it('gives every attempt the time left before giving up as its timeout', async () => {
    void service.wake();

    const first = http.expectOne(HEALTH_URL);
    expect(first.request.timeout).toBe(GIVE_UP_AFTER_MS);
    first.error(new ProgressEvent('error'), { status: 0 });
    await vi.advanceTimersToNextTimerAsync();

    expect(http.expectOne(HEALTH_URL).request.timeout).toBe(GIVE_UP_AFTER_MS - 500);
  });

  it('waits for a /health request that Render holds open while the instance starts', async () => {
    const isAwake = service.wake();
    const held = http.expectOne(HEALTH_URL);

    await vi.advanceTimersByTimeAsync(20_000);
    http.expectNone(HEALTH_URL);
    held.flush(HEALTHY);

    await expect(isAwake).resolves.toBe(true);
  });

  it('gives up without a new attempt when a held request times out at the deadline', async () => {
    let isAwake: boolean | undefined;
    void service.wake().then((result) => (isAwake = result));
    const held = http.expectOne(HEALTH_URL);

    await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS);
    held.error(new ProgressEvent('timeout'), { status: 0, statusText: 'Request timeout' });
    await vi.runAllTimersAsync();

    expect(isAwake).toBe(false);
    expect(service.status()).toBe(WAKE_STATUSES.UNREACHABLE);
    http.expectNone(HEALTH_URL);
  });

  it('gives up after about 90 s and can be retried', async () => {
    const start = Date.now();
    let isAwake: boolean | undefined;
    void service.wake().then((result) => (isAwake = result));

    while (isAwake === undefined && Date.now() - start <= GIVE_UP_AFTER_MS) {
      failAsWaking();
      await vi.advanceTimersToNextTimerAsync();
    }

    expect(isAwake).toBe(false);
    expect(Date.now() - start).toBe(GIVE_UP_AFTER_MS);
    expect(service.status()).toBe(WAKE_STATUSES.UNREACHABLE);

    const retried = service.wake();
    expect(service.status()).toBe(WAKE_STATUSES.WAKING);
    http.expectOne(HEALTH_URL).flush(HEALTHY);
    await expect(retried).resolves.toBe(true);
  });

  it('shares one poll between concurrent callers and skips polling once awake', async () => {
    const first = service.wake();
    const second = service.wake();
    http.expectOne(HEALTH_URL).flush(HEALTHY);
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);

    await expect(service.wake()).resolves.toBe(true);
    http.expectNone(HEALTH_URL);
  });

  it('polls again when forced after the server answered, e.g. after SERVER_SHUTDOWN (#51, F15)', async () => {
    const first = service.wake();
    http.expectOne(HEALTH_URL).flush(HEALTHY);
    await expect(first).resolves.toBe(true);

    const forced = service.wake({ isForced: true });

    expect(service.status()).toBe(WAKE_STATUSES.WAKING);
    failAsWaking();
    await vi.advanceTimersToNextTimerAsync();
    http.expectOne(HEALTH_URL).flush(HEALTHY);
    await expect(forced).resolves.toBe(true);
    expect(service.status()).toBe(WAKE_STATUSES.AWAKE);
  });

  describe('startedAt (ADR-0076)', () => {
    it("reads the server's start from its uptime, in epoch ms on this device's clock", async () => {
      const startedAt = service.startedAt();

      const request = http.expectOne(HEALTH_URL);
      expect(request.request.timeout).toBe(STARTED_AT_TIMEOUT_MS);
      request.flush({ status: 'ok', uptime: 42.5 });

      await expect(startedAt).resolves.toBe(Date.now() - 42_500);
      expect(service.status()).toBe(WAKE_STATUSES.IDLE);
    });

    it.each([
      [
        'a failed request',
        (request: ReturnType<HttpTestingController['expectOne']>) => {
          request.error(new ProgressEvent('error'), { status: 0 });
        },
      ],
      [
        'a body without uptime',
        (request: ReturnType<HttpTestingController['expectOne']>) => {
          request.flush({ status: 'ok' });
        },
      ],
      [
        'a negative uptime',
        (request: ReturnType<HttpTestingController['expectOne']>) => {
          request.flush({ status: 'ok', uptime: -1 });
        },
      ],
      [
        "Render's loading page",
        (request: ReturnType<HttpTestingController['expectOne']>) => {
          request.flush('<!doctype html><title>Service waking up</title>');
        },
      ],
    ])('resolves null after %s, without retrying', async (_case, answer) => {
      const startedAt = service.startedAt();

      answer(http.expectOne(HEALTH_URL));

      await expect(startedAt).resolves.toBeNull();
      http.expectNone(HEALTH_URL);
    });
  });
});
