---
status: accepted
date: 2026-12-10
---

# ADR-0145: A refused origin can read the 403 of `/health`

`GET /health` answers a foreign `Origin` with the same `403` as before, and now adds `Access-Control-Allow-Origin: <that origin>` and `Vary: Origin` to it. Nothing else changes: the body is the fixed `{ statusCode, error, message: 'Origin not allowed' }` every refusal has, and every other route, method and the Socket.io handshake keep refusing without a CORS header. A page served from an origin missing in `ALLOWED_ORIGINS` can then tell the server's refusal from a sleeping server ([ADR-0146](0146-origin-refused-wake-state.md)). Details in [Server: Plugins](../server.md#plugins) and [Deployment: Backend (Render)](../deployment.md#backend-render) (#114).

## What a refused page saw before

The browser reported the 403 as a network error, because it carried no CORS header: the status line showed "Waking up the server…" for 90 s, then "The server is not responding". Checked on 2026-12-10 on the dev stack, with `ALLOWED_ORIGINS=http://localhost:4600` and the client served from `http://localhost:4601`: `curl -H 'Origin: http://localhost:4601' /health` gave `403` and no `access-control-*` or `vary` header, the page showed the waking line for the whole 15 s watched, and every `/health` attempt ended `net::ERR_FAILED`. Only a misconfigured deploy gets there (a new Pages project, a custom domain, an origin missing from the list): the developer sees it, not the players.

## What the header discloses

Any site may now read this 403, so it learns that a server answers at that URL and that the site's own origin is refused. Neither is a secret: `/health` is public to every client without an `Origin`, the refusal is the site's own, and the body is the constant every other refusal has (a spec compares the two). The list of allowed origins is not revealed, and the 200 of an allowed origin stays unreadable to a refused one. The resource the policy guards, the free tier's CPU and sockets, is spent no more than before: the request is refused by the same hook, before the route runs.

## Considered options

- **`Access-Control-Allow-Origin: <origin>` with `Vary: Origin`, on `GET /health` only (chosen):** the same shape the allowed origins get from `@fastify/cors`, which already sets `Vary: Origin`; without `Vary` a cache could hand the header to another origin. One route, so the policy stays "403 everywhere" for the rest.
- **`Access-Control-Allow-Origin: *`:** no reflection and no `Vary`, but a different rule from the allowed answer's, and a header that any intermediary may serve to anyone. Rejected for the sake of one shape.
- **The header on every 403:** a page could then read the handshake's 403 too, and a foreign site could probe any route. Rejected: nothing but `/health` needs it.
- **A page-side guess (give up sooner, or compare `window.location` with the server's list):** the page cannot know the list, and a shorter deadline would turn a slow cold start into a false refusal. Rejected.
- **Leaving it:** the cost is only the developer's, once per misconfigured deploy, but the wrong message ("not responding") sends them to look at Render instead of `ALLOWED_ORIGINS`.

## Consequences

- The 403 hook sets the two headers itself: it returns before `@fastify/cors` runs, so the plugin cannot. Only `GET` on the route `/health` (any query string) gets them; the path is one exported constant, shared with the route.
- The preflight (`OPTIONS`) of a foreign origin stays refused without headers. A plain `GET` with no custom header is a simple request and needs none, which is all the client's poll sends.
- The Socket.io handshake of a refused origin is unchanged: the client never reaches it, because its poll stops first ([ADR-0146](0146-origin-refused-wake-state.md)).

## Links

- Added on 2026-12-10 for [#114](https://github.com/fabogit/battleship/issues/114), deferred from the M2 review ([#53](https://github.com/fabogit/battleship/issues/53), F18).
- Amends: [ADR-0021](0021-origin-policy.md) (D21: the 403 of `/health` carries the refused origin)
- Spec: [Server: Plugins](../server.md#plugins) · [Deployment: Backend (Render)](../deployment.md#backend-render)
- Related: [ADR-0024](0024-preview-origins.md) (preview origins) · [ADR-0075](0075-client-connection-states.md) (client connection states) · [ADR-0146](0146-origin-refused-wake-state.md) (the client state)
- Issues: [#114](https://github.com/fabogit/battleship/issues/114) · [#53](https://github.com/fabogit/battleship/issues/53) · [#51](https://github.com/fabogit/battleship/issues/51)
