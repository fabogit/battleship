---
status: accepted
date: 2026-12-10
---

# ADR-0143: Protocol version 9 for the room bounds

`PROTOCOL_VERSION` goes from 8 to 9 ([ADR-0017](0017-protocol-versioning.md)). The match time limit ([ADR-0141](0141-match-time-limit.md)) and the room age ([ADR-0142](0142-room-age.md)) change what the server can send and refuse:

- `GAME_OVER_REASONS` gains `TIME_LIMIT`, and `gameOver.winner` is `null` for a `TIME_LIMIT` draw too, not only for `ABANDONED`.
- `battle.matchRemainingMs` is new: the time left before the match ends with `TIME_LIMIT`.
- `gameOver.isRematchOffered` is new, and `REMATCH_CHOICE` with `SAME_RULES` or `CHANGE_RULES` is `NOT_ALLOWED` when it is `false`.
- `ROOM_CLOSED_REASONS` gains `ROOM_AGE`.

The reason for the bump is that a version 8 client would mislead its player. It has no words for `TIME_LIMIT` or `ROOM_AGE`, and its text tables are keyed by reason. It would show rematch buttons that the server refuses, and it would read a `null` winner as an abandoned match. A version 8 tab is refused at the handshake with `PROTOCOL_MISMATCH` and asked to reload, as for every bump since [ADR-0084](0084-protocol-version-3.md).

The order of a deploy matters too. A version 9 client that reached a version 8 server would expect `matchRemainingMs` and `isRematchOffered`, which that server never sends. The version check stops that pairing as well.

**The merge waits for #151.** Pages deploys on every push to `main`, and Render only after CI passes. On #148 (protocol 8) that left the two on different versions for about 4 days, and every page was refused ([Roadmap: Open risks](../roadmap.md#open-risks)). This bump merges only after #151 makes Pages wait for CI too, and after its first deploy is checked.

## Considered options

- **Keeping the bounds off the wire:** the server could end the match and close the room without telling the client why. The client would then offer a rematch that the server refuses, and word a time limit as an abandoned match. A room bound that the client must explain cannot stay off the wire.
- **Two bumps, one for the match limit and one for the room age:** both ship in one PR and one deploy, so a second version would separate nothing. The 10-minute warning uses the same field, `matchRemainingMs`, and needs no bump of its own.
- **Reusing `ABANDONED` for the time limit:** no new reason, but a `TIME_LIMIT` with a winner would contradict "both players AFK", and a version 8 client would still word it wrongly.

## Consequences

- Version 8 clients are refused after the deploy. A Render deploy drops every room anyway, since rooms live in memory, so the bump costs no match in progress.
- The Postman collection's `protocolVersion` variable and the `ECHO` example say 9, and so does `docs/domain.md`. The core smoke test pins it, and the wire-values test pins `TIME_LIMIT` and `ROOM_AGE`.

## Links

- Added on 2026-12-10 for [#133](https://github.com/fabogit/battleship/issues/133), the only M5 issue allowed to bump the protocol, approved by the M5 hub.
- Spec: [Protocol: Handshake](../protocol.md#handshake) · [Protocol: Snapshot](../protocol.md#snapshot) · [Protocol: Server → client](../protocol.md#server--client) · [Domain: Constants](../domain.md#constants)
- Related: [ADR-0017](0017-protocol-versioning.md) (protocol versioning) · [ADR-0127](0127-protocol-version-8.md) (version 8) · [ADR-0141](0141-match-time-limit.md) · [ADR-0142](0142-room-age.md)
- Issues: [#133](https://github.com/fabogit/battleship/issues/133) · [#151](https://github.com/fabogit/battleship/issues/151) (Pages waits for CI)
