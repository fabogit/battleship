---
status: accepted
date: 2026-12-09
---

# ADR-0140: A session lost before the socket connects

The `handshake` middleware binds a valid session to its seat ([ADR-0063](0063-session-rebinding.md)), but the socket connects later. In `socket.io` 4.8.4, `Namespace._add` runs the middlewares, then defers `_doConnect`, and with it `connection`, to `process.nextTick`. Whatever runs in that window can close the room or free the seat.

Before this decision, the `connection` listener assumed the room was still there. It returned early without clearing `socket.data.binding` when the room was gone, so the client got nothing and kept a binding to a removed room. A freed seat was worse: the socket joined the room bound to an empty seat, and the `STATE` projection threw, so the containment of [ADR-0104](0104-room-failure-containment.md) closed the room with `SERVER_ERROR` for the other player too (#141).

The `connection` listener now looks the session up again with `checkHandshake`, as the middleware did. The seat is still held when the room is open and the same seat holds the handshake's secret. Otherwise the listener:

1. deletes `socket.data.binding`, so the socket plays no seat, and `room-handlers` sees no session to resume;
2. logs "Session lost before connection" at `info`;
3. closes the Engine.IO connection (`socket.conn.close()`), not the namespace.

The client sees `transport close`, so Socket.io reconnects on its own. Its handshake sends the same stored session, which the middleware now refuses with `SESSION_INVALID`. From there it is the path of a server restart ([ADR-0070](0070-client-handshake-refusals.md)): the client drops the credentials, connects again without them, and the room page explains the lost seat ([ADR-0076](0076-refused-seat-explanation.md)). A second lookup that throws counts as a lost seat, and is logged as "Handshake failed": a `connection` listener that throws ends the process, as a middleware that throws would ([ADR-0104](0104-room-failure-containment.md)).

## Considered options

- **`ROOM_CLOSED`:** the client handles it on a connected socket, but its `reason` must be one of `ROOM_CLOSED_REASONS`, and none says that a player left. `SERVER_ERROR` or a TTL would explain the wrong cause. A new reason changes the wire, which means a protocol bump for a one-tick race. And when only the seat was freed, the room is not closed.
- **A namespace disconnect (`socket.disconnect()`):** it carries no code. The client reads `io server disconnect`, does not reconnect, and shows "Disconnected" with a retry button. The stored session stays until the player presses it, and only then does `SESSION_INVALID` arrive.
- **`socket.disconnect(true)`:** it sends the namespace disconnect packet before it closes the connection, so the client reads `io server disconnect` and does not reconnect, as above.
- **Checking only that the room is open:** it misses a freed seat in a room that is still open, where a later `JOIN_ROOM` could give the seat to someone else while this socket is bound to it.
- **Binding in the `connection` listener instead of the middleware:** the middleware must still look the session up to refuse it, and the window then lies between that check and the binding. This is the same second lookup, in a different place.

## Consequences

- A socket never stays bound to a seat that it does not hold, and a closed room leaves no binding that `removeRoom` cannot reach.
- The lost seat costs the client one reconnection. During it, the status line says it is reconnecting before the room page explains the refusal.
- The window is not one this server's own code is known to reach. In 4.8.4 the middleware itself runs in a microtask after the packet is read (`await this._createSocket`), so another socket's command, which Socket.io dispatches on `process.nextTick`, runs before the middleware or after `connection`, not between them. The check does not depend on that order, so it also holds after a Socket.io upgrade, or with an asynchronous middleware.

## Links

- Added on 2026-12-09 for [#141](https://github.com/fabogit/battleship/issues/141), found by the health check of 2026-11-14.
- Spec: [Server: Sessions & reconnection](../server.md#sessions--reconnection)
- Related: [ADR-0063](0063-session-rebinding.md) (session rebinding) · [ADR-0070](0070-client-handshake-refusals.md) (handshake refusals) · [ADR-0072](0072-seat-presence.md) (seat presence) · [ADR-0104](0104-room-failure-containment.md) (failure containment)
- Issues: [#141](https://github.com/fabogit/battleship/issues/141) · [#54](https://github.com/fabogit/battleship/issues/54)
