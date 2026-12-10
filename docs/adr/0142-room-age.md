---
status: accepted
date: 2026-12-10
---

# ADR-0142: A room offers no rematch after 3 hours

The match time limit ([ADR-0141](0141-match-time-limit.md)) bounds one match, not the room. A resolved rematch stops the game-over TTL and starts a new match, so before this decision two clients that chose `SAME_RULES` after every match kept one room open without limit. A scratch test in the M4 review left a room open after 40 idle matches (#55, F10). A pre-match loop did the same: the second seat leaves and joins again before each negotiation runs out, and the waiting TTL starts again on every leave.

A room now has an age, counted from its creation, and `MAX_ROOM_AGE_MS` (10 800 000 ms, 3 hours) bounds it:

- **The age:** `createdAt` is set by `createRoom` and copied through every transition. Nothing resets it: no join, rematch, leave or reconnection.
- **No rematch:** `endMatch` decides `isRematchOffered = now < createdAt + MAX_ROOM_AGE_MS` when the match ends, whatever the reason. The decision holds for that whole game over, so a player who comes back after the age still has the rematch they were offered. When it is `false`:
  - `REMATCH_CHOICE` with `SAME_RULES` or `CHANGE_RULES` is refused with `NOT_ALLOWED`;
  - `LEAVE` and `LEAVE_ROOM` still work;
  - the room closes with the game-over TTL, reason `GAME_OVER_TTL`, as today.
- **No more waiting:** a room past its age never goes back to `WAITING_FOR_OPPONENT`. A seat freed at game over or before the match (by `LEAVE`, `LEAVE_ROOM`, a forfeit, or a player moving on) closes the room instead. The player left in it gets `ROOM_CLOSED` with the new reason `ROOM_AGE`, before any `STATE` of a waiting room goes out. A room that is already waiting when it reaches the age closes the same way, on the new `ROOM_AGE` room timer, even if its waiting TTL runs later. The server logs "Room expired" with the `reason` `ROOM_AGE`.
- **The client:**
  - At a game over that offers no rematch, the rematch toggles and choices give way to: "This room has been open for 3 hours, so it offers no rematch. Leave it and create a new room to play again." The "Leave room" link stays.
  - `ROOM_CLOSED` with `ROOM_AGE` reads: "This room had been open for 3 hours, the longest a room stays open. Create a new room to play again."

A room in negotiation, placement or battle is not cut. The age takes effect at the next game over, or when the room would wait again.

**The worst case** is a match that ends just before 3 hours, so it still offers a rematch, and a rematch that resolves at the end of its game-over TTL, up to 2 minutes later. After it come a negotiation of up to 10 minutes (`NEGOTIATION_TTL_MS`), a placement of up to 1 minute (the start countdown inside it), a match of up to 90 minutes, and the game-over TTL of 2 minutes: 3 h + 105 min, **about 4 h 45 min**. Before this decision, it was unbounded. A room that waits again just before the age closes at the age, or at the end of the negotiation and match that a join starts. A `JOIN_ROOM` handled at the age or later, before the `ROOM_AGE` timer has run (a busy event loop), is refused with `ROOM_NOT_FOUND`, as if the room were already gone.

What an honest player meets: two friends rematching all evening see, at the first game over after 3 hours, the sentence above instead of the rematch buttons. One click home and a new link go on playing.

## Considered options

- **4 hours (the first proposal), or 6 hours:** worst cases of about 6 h 15 min or 9 h 15 min with the longer match limits. 3 hours was chosen with the 90-minute match ([ADR-0141](0141-match-time-limit.md)): it still fits an evening of rematches.
- **The age from the last join instead of the creation:** a `LEAVE` and a `JOIN_ROOM` cost two events, so a script could reset it at will.
- **A cap on the number of matches per room:** with scripted matches at the 90-minute limit, N matches still mean N × 90 minutes. The age bounds time directly.
- **Closing the room at the age in any phase:** simpler, with one timer and one reason, but it cuts a match in progress, and the client drops the game-over screen on `ROOM_CLOSED`. The issue asks to stop at the next game over.
- **Only refusing the rematch, and letting a freed seat wait as today:** the design note proposed it first. A pre-match `LEAVE`/`JOIN_ROOM` loop, or a `LEAVE` at a game over past the age followed by a join, would then reach a new match in a room past its age. Closing instead of waiting ends both.
- **`GAME_OVER_TTL` as the reason when a leave closes the room:** the player left behind would read that the room expired after the match, which is not why it closed.

## Consequences

- One room lives at most about 4 h 45 min. Fake-clock tests drive an idle rematch chain, a `LEAVE` at game over after the age, a waiting room that reaches the age, and a pre-match `LEAVE`/`JOIN_ROOM` loop to their end.
- `ROOM_CLOSED_REASONS` gains `ROOM_AGE`, `GameOverSnapshot` gains `isRematchOffered`, and `REMATCH_CHOICE` has a new `NOT_ALLOWED` case: protocol 9 ([ADR-0143](0143-protocol-version-9.md)).
- `ROOM_TIMER_KINDS` gains `ROOM_AGE`, which runs only while a room waits.
- The bound is per room, not per client. A client with `MAX_ROOMS` sockets that creates its rooms again every 10 minutes still holds every place, with one socket and one event per place. That stays the cheapest way to fill the server ([Roadmap: Open risks](../roadmap.md#open-risks)).

## Links

- Added on 2026-12-10 for [#133](https://github.com/fabogit/battleship/issues/133), with the value approved by the M5 hub and the close on `ROOM_AGE` accepted by it after the design note.
- Spec: [Server: Game over & rematch](../server.md#game-over--rematch) · [Server: Room lifecycle](../server.md#room-lifecycle) · [Server: Hardening](../server.md#hardening) · [Protocol: Server → client](../protocol.md#server--client) · [Domain: Constants](../domain.md#constants)
- Related: [ADR-0141](0141-match-time-limit.md) (match time limit) · [ADR-0143](0143-protocol-version-9.md) (protocol 9) · [ADR-0096](0096-waiting-ttl.md) (waiting TTL) · [ADR-0097](0097-room-closed-notice.md) (`ROOM_CLOSED`) · [ADR-0123](0123-rematch-choices-and-leave.md) (rematch choices) · [ADR-0124](0124-rematch-needs-both-seats.md)
- Issues: [#133](https://github.com/fabogit/battleship/issues/133) · [#55](https://github.com/fabogit/battleship/issues/55) (F10)
