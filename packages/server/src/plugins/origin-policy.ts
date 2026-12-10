// HTTP side of the origin policy (ADR-0021): the 403 hook and CORS. The Socket.io handshake applies the same matcher
// in the `socket-io` plugin.

import cors from '@fastify/cors';
import fp from 'fastify-plugin';

import { corsOrigin, type OriginMatcher } from '../origins.js';

/** The path of the health route, the one answer a refused origin may read (ADR-0145). */
export const HEALTH_PATH = '/health';

/** What the `origin-policy` plugin needs. */
export interface OriginPolicyOptions {
  /** The matcher built from `ALLOWED_ORIGINS` (ADR-0021, ADR-0024); the `socket-io` plugin gets the same one. */
  readonly isOriginAllowed: OriginMatcher;
}

/**
 * Refuses HTTP requests from foreign origins with a plain 403 before any route runs, and answers CORS for the allowed
 * ones. The 403 of `GET /health` alone carries the refused origin in `Access-Control-Allow-Origin`, so the page can read
 * the refusal instead of a network error (ADR-0145); its body is the same fixed one as everywhere. Wrapped with
 * `fastify-plugin`, so the hook applies to the routes of the instance that registers it.
 */
export default fp<OriginPolicyOptions>(
  (app, options, done) => {
    const { isOriginAllowed } = options;

    app.addHook('onRequest', async (request, reply) => {
      const { origin } = request.headers;
      if (!isOriginAllowed(origin)) {
        // A refused origin is always present: an absent `Origin` is admitted. `Vary` keeps a cache from handing this
        // header to another origin, as for the allowed ones.
        if (origin !== undefined && request.method === 'GET' && request.routeOptions.url === HEALTH_PATH) {
          void reply.header('access-control-allow-origin', origin).header('vary', 'Origin');
        }
        return reply.code(403).send({ statusCode: 403, error: 'Forbidden', message: 'Origin not allowed' });
      }
    });

    // Socket.io handles /socket.io/ requests before Fastify sees them, so CORS is configured on both.
    // Both apply the matcher, so the policy does not depend on the hook above running first.
    void app.register(cors, {
      origin: (origin, callback) => {
        callback(null, corsOrigin(isOriginAllowed, origin));
      },
    });

    done();
  },
  { name: 'origin-policy', fastify: '5.x' },
);
