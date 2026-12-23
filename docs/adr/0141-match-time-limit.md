---
status: accepted
date: 2026-12-10
---

# ADR-0141: A match ends after 90 minutes, won on hits

The AFK rule ([ADR-0101](0101-afk-forfeit.md)) counts consecutive timeouts only, so a match that is played has no bound on its length. Before this decision, a client that played both seats could hold a room for 599 turns, two timeouts and one shot per seat, repeated: about 20 hours at 120 s turns. A seat that dropped and came back within `DISCONNECT_FORFEIT_MS` kept the match paused, with a new forfeit clock on each return, without limit (#133, #54 F5).

No timeout rule can lower one floor. Each seat fires at each cell at most once, so a match has at most 199 firing turns. A script that fires just before every deadline looks the same as a slow honest player: 199 × 120 s ≈ 6.6 hours. Only time can bound it.

A match now ends `MAX_MATCH_MS` (5 400 000 ms, 90 minutes) after its entry into `IN_PROGRESS`:

- **The clock:** `BattleRoom.matchEndsAt` is set by `startBattle`, at the end of placement, so the dice animation counts. It never moves. A pause does not stop it, unlike the turn timer, so a drop/return loop counts too.
- **The end:** the `MATCH` room timer runs `timeOutMatch` at `matchEndsAt`, paused or not ([ADR-0065](0065-clock-and-room-timers.md)). From `matchEndsAt` on, every battle command (`FIRE`, `UPDATE_TARGETS`, `SET_PAUSED`, `SURRENDER`) is refused with `WRONG_PHASE`, even if a busy event loop has not run the timer yet, so a shot that arrives late cannot change the result. This differs from the turn timer, where a `FIRE` handled before the timer runs still counts ([ADR-0099](0099-turn-timer.md)): a late shot there only replaces the timeout action, while here it could turn a draw into a win. Its task is contained like every room timer ([ADR-0104](0104-room-failure-containment.md)). The match goes to `GAME_OVER` with the new reason `TIME_LIMIT`, and the game-over TTL and rematch follow as after any match. The server logs "Match timed out" (`roomId`, `winner`), then "Room phase changed".
- **The winner:** the seat with more hits wins. Hits are the cells of the opponent's fleet that the seat has fired at, `countHits(board)` in core, read from the ship coordinates and the shots on that board. Misses do not count, and neither do ships sunk, the turn in progress or a draft. With equal hits the match is a **draw**: `winner` is `null`, as for `ABANDONED`, and the reason `TIME_LIMIT` tells the two apart. A staller who is behind still loses.
- **On the wire:** `battle.matchRemainingMs` gives the time left, `matchEndsAt − now`, never below 0. It keeps going down while the match is paused, and a reload gets the same value as the other seat. It is part of protocol 9 ([ADR-0143](0143-protocol-version-9.md)).
- **The client:**
  - Once the match has `MATCH_ENDING_WARNING_MS` (10 minutes) left or less, the battle screen shows a line under the status: "The match ends in N minutes: the player with more hits then wins.", and "in less than a minute" for the last one. The line counts down each minute but is not live; a visually hidden polite live sentence announces it only when the last 10 minutes begin and when the last minute does, so a screen reader is not interrupted ten times.
  - At `TIME_LIMIT` the subheading gives both counts, which the client reads from the game-over boards with `countHits`: "Time ran out, and you had more hits: 12 against Grace's 9.", or the loser's mirror of it.
  - A draw has the heading "Draw" and "Time ran out with 9 hits each.". `ABANDONED` keeps "Match abandoned", and the lobby words a draw left behind as "The last match was a draw.".
  - The match countdown never freezes, so the client's one-second ticker runs for the whole battle, not only while the turn timer runs.

What an honest player meets:

- At 120 s turns, only a match that averages more than about 38.6 s per turn over 140 turns, or 27.1 s per turn at the 199-turn maximum.
- At 60 s turns, a match of more than 90 turns that uses nearly every second of each.
- At 30 s turns, only a match of more than 180 turns that uses nearly every second of each.
- At 15 s turns, nothing, unless pauses add more than 40 minutes: 199 × 15 s is about 50 minutes.
- A flaky phone meets nothing new: an absence is still forfeited at 180 s, and short drops only add pause time.

ADR-0101 is unchanged: two idle players still end `ABANDONED` at the fifth timeout, long before the limit. The time limit is a second bound on top of it. [ADR-0142](0142-room-age.md) bounds the chain of matches in one room.

## Considered options

- **A draw at the time limit, whatever the score (the first proposal):** simpler, with no count on the wire. But it rewards a staller who is behind: they lose nothing by running the clock down. The hub chose a win on hits on 2026-12-10.
- **2 hours, or 3 hours:** both still bound the room, at a worst case of about 6 h 15 min or 9 h 15 min. 90 minutes was chosen with the room age of 3 hours ([ADR-0142](0142-room-age.md)). It is reachable by a slow player at 60–120 s turns, which the warning and the result on hits make fair.
- **An absence budget per seat for the whole match:** it bounds the drop/return loop, but not a connected script, which the time limit already bounds. At a cap of 180 s it forfeits a phone after about 5 app switches of 30 s. It also changes what `forfeitRemainingMs` means ([ADR-0072](0072-seat-presence.md)).
- **A cap on the total timeouts per seat:** it lowers 20 hours only to about 7–8 hours, since the 199-turn floor stays. It hits a lazy honest player at 15 s turns with `AUTO_RANDOM_SHOT`, and forfeits without the AFK warning, since `afkCount` counts consecutive timeouts only.
- **A `FIRE` that takes one off the AFK count instead of resetting it:** no wire change, but one timeout and one shot in turn never forfeits: about 13 hours.
- **Counting sunk ships, or shots fired, instead of hit cells:** sunk ships tie too often, and shots reward firing at water. Hit cells are what the boards already show.
- **Freezing the match clock during a pause:** the drop/return loop would be unbounded again.

## Consequences

- Every match ends within 90 minutes of its entry into `IN_PROGRESS`: the scripted 599-turn pattern, the drop/return loop and an idle match. A fake-clock test drives each pattern to the limit.
- `GAME_OVER_REASONS` gains `TIME_LIMIT`, and `GameOverSnapshot.winner` is `null` for a `TIME_LIMIT` draw too: protocol 9 ([ADR-0143](0143-protocol-version-9.md)).
- `ROOM_TIMER_KINDS` gains `MATCH`, started once per match and stopped with the phase.
- A client that ignores the warning still gets a fair end: the result is on hits, which both players see throughout.

## Links

- Added on 2026-12-10 for [#133](https://github.com/fabogit/battleship/issues/133), with the values, the result on hits and the warning approved by the M5 hub.
- Spec: [Server: Turns](../server.md#turns) · [Server: Disconnection & pause](../server.md#disconnection--pause-in_progress) · [Server: Room lifecycle](../server.md#room-lifecycle) · [Protocol: Snapshot](../protocol.md#snapshot) · [Domain: Constants](../domain.md#constants)
- Amends: [ADR-0101](0101-afk-forfeit.md) (AFK forfeit: a played match is now bounded)
- Related: [ADR-0142](0142-room-age.md) (room age) · [ADR-0143](0143-protocol-version-9.md) (protocol 9) · [ADR-0065](0065-clock-and-room-timers.md) (room timers) · [ADR-0074](0074-pause.md) (pause) · [ADR-0109](0109-afk-warning.md) (AFK warning)
- Issues: [#133](https://github.com/fabogit/battleship/issues/133) · [#54](https://github.com/fabogit/battleship/issues/54) (F5) · [#55](https://github.com/fabogit/battleship/issues/55) (F10)
