---
status: accepted
date: 2026-12-10
---

# ADR-0146: A wake state for a refused origin

When the first `GET /health` answers with the origin policy's 403, `ServerWakeService` stops polling and sets the status `origin-refused`. The status line says "This site is not allowed to use the server." with a hint that the address is missing from the server's allowed origins, in the error tone, with a "Try again" button; the socket is not opened. A cold start is unchanged. Details in [Client: Connection states](../client.md#connection-states) and [Client: Cold-start handling](../client.md#cold-start-handling) (#114).

## Choices

- **What counts as a refusal:** an `HttpErrorResponse` with status 403 and a JSON body whose `statusCode` is 403. The browser lets the page read a 403 only when it carries `Access-Control-Allow-Origin` for its origin, which only [ADR-0145](0145-refused-origin-readable-on-health.md) makes the server send, on `/health`. The body is checked as well, as a healthy answer's is, so a 403 from a proxy or Render's own page is still "waking". Any other failure, status 0 included, keeps the cold-start rule.
- **Reached within one poll:** the first attempt already reads it, about one round trip, not after `GIVE_UP_AFTER_MS`. Measured on the dev stack from the refused origin: one `/health` request, status 403, the new line 1 s after load.
- **Stops polling:** waiting changes nothing, the server will say no every time, and a slow poll would only add requests to a server that is refusing them. "Try again" polls once more, forced, as after `UNREACHABLE`; a developer who fixed `ALLOWED_ORIGINS` can also reload.
- **Not `UNREACHABLE`, not a close reason:** the server answered, so "not responding" is false, and the socket never opened, so there is no `CloseReason` for it. It is a wake status, which is what `ServerStatus` reads first.
- **The words:** the line names the site, not the player's browser or network, because the player cannot fix it; the hint says who can. English in `server-status.text.ts`, translated with the rest in #37.

## Considered options

- **Keep polling slowly after the refusal:** recovers by itself when the list is fixed, but a deploy fix is followed by a reload anyway, and the page would poll a server that refuses it for as long as it stays open. Rejected.
- **A `CloseReason` or a socket state:** the refusal comes before any socket. Rejected.
- **Only a longer or different message after 90 s:** the page cannot tell the cases apart without the readable 403. Rejected, see [ADR-0145](0145-refused-origin-readable-on-health.md).

## Consequences

- A server older than [ADR-0145](0145-refused-origin-readable-on-health.md) (no header on the 403) still looks like a cold start to a refused page: the client degrades to the old behaviour, it does not break. It lasts until Render deploys the server change.
- The handshake refusal of a foreign origin stays what [ADR-0075](0075-client-connection-states.md) describes: retried by Socket.io, shown with its error. A refused page does not get that far.

## Links

- Added on 2026-12-10 for [#114](https://github.com/fabogit/battleship/issues/114).
- Spec: [Client: Connection states](../client.md#connection-states) · [Client: Cold-start handling](../client.md#cold-start-handling)
- Related: [ADR-0075](0075-client-connection-states.md) (client connection states) · [ADR-0145](0145-refused-origin-readable-on-health.md) (the readable 403)
- Issues: [#114](https://github.com/fabogit/battleship/issues/114) · [#53](https://github.com/fabogit/battleship/issues/53)
