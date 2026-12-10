# Battleship

Real-time 1v1 Battleship in the browser: two players meet in a private room, place their fleets and fire at each other's board until one fleet is sunk. The definitions follow the [specification](docs/overview.md) and the [decisions](docs/adr/README.md).

## Language

### Rooms and players

**Room**:
A private space for exactly two players, shared via link (`/r/<roomId>`). It outlives a match: a rematch is played in the same room. "Lobby" names the client's waiting screen (`features/lobby`), not the room.
_Avoid_: lobby (for the room itself), game

**Seat**:
One of the two public positions in a room: `P1` for the creator, `P2` for the joiner. A player keeps their seat until they leave or forfeit it, or until the room expires or fails; a joiner takes whichever seat is free.
_Avoid_: host, slot

**Away**:
A seat no connection is bound to: its player closed the tab, lost the network or moved to another room once the room was past the wait (moving on from a waiting room frees the seat instead). An away seat is kept for `DISCONNECT_FORFEIT_MS`, then forfeited; a connection replaced by a newer one leaves its seat connected.
_Avoid_: offline, absent

**Leave**:
A player freeing their own seat with `LEAVE_ROOM` ("Leave room"): the seat is free for someone else at once, and the room closes when nobody is left. During the match, leaving is a surrender, which keeps the seat; at game over, it is the `LEAVE` rematch choice, and so is any way off the room page.
_Avoid_: quit, exit, kick

**Closed room**:
A room removed because nobody is left in it: its last seat was freed by `LEAVE_ROOM`, a forfeit, or its only player moving on to another room while it waited ("Room closed" in the logs).
_Avoid_: expired room (for this case)

**Expired room**:
A room removed because a TTL ran out: the waiting TTL, `WAITING_TTL_MS` after it started waiting with nobody joining, the negotiation TTL, `NEGOTIATION_TTL_MS` after a join with the rules not confirmed by both, or the game-over TTL, `GAME_OVER_TTL_MS` after the match; or because it reached its room age while waiting, or a seat was freed after it ("Room expired" in the logs, reason `ROOM_AGE`). A player still in it gets `ROOM_CLOSED` with the reason. The UI calls both a closed room ("This room has closed").
_Avoid_: closed room (in server code and logs)

**Failed room**:
A room removed because the server failed while handling it: a transition, a room timer or a presence update threw after a change was stored ("Room failed" in the logs). Its timers stop, and a player still in it gets `ROOM_CLOSED` with the reason `SERVER_ERROR` and loses the seat. The UI calls it a closed room too.
_Avoid_: crashed room, expired room (for this case)

**Room timer**:
One of a room's server-side timers (`RoomTimers`), at most one per kind: the placement end, the turn timer, the match time limit, a seat's forfeit, the room age, and the waiting, negotiation and game-over TTLs. The server sets them again from the room's stored state after every change.
_Avoid_: scheduler, timeout (for the timer itself)

**Nickname**:
The name a player chooses before creating or joining a room; trimmed, non-empty, at most `NICKNAME_MAX_LENGTH` characters, rendered as text only.
_Avoid_: username

**Player secret**:
The credential the server returns on `CREATE_ROOM` and `JOIN_ROOM`; it is never sent to the other player.
_Avoid_: token, password

**Session**:
A room id plus its player secret, stored by `SessionStore`, that binds a reconnecting socket back to its seat. The latest connection to a seat wins.
_Avoid_: login

**Current room**:
The room a tab is in now: the room of its last accepted `CREATE_ROOM` or `JOIN_ROOM`, or the stored room it reopened from a link. The handshake sends its session. Each tab keeps its own, across reloads; another stored room the tab has left shows "You left this room".
_Avoid_: active room

**Share dialog**:
The modal on the waiting screen that shows the room link as a QR code and in a read-only field, with "Copy link" and "Other apps…". "Share link" opens it on a computer; a phone opens the system share sheet instead.
_Avoid_: share modal, popup

**Seat binding**:
The link between a connected socket and the seat it plays, set when the socket creates or joins a room, or at the handshake from a session; the server takes the sender's seat from it. It lasts as long as the socket; a session restores it after a reconnection.
_Avoid_: login, attachment

**Phase**:
The stage a room is in: `WAITING_FOR_OPPONENT`, `RULES_NEGOTIATION`, `PLACEMENT`, `IN_PROGRESS` or `GAME_OVER`.
_Avoid_: stage, status

**Good faith**:
The design principle that players cooperate to play a match: the room is symmetric, with no host and no kick, and conflicts are resolved by mutual confirmation.

### Rules

**Rules**:
The settings of a room that both players agree on before placement: extra turn on hit, adjacent ships, turn time limit, salvo mode and timeout action.
_Avoid_: settings, options

**Rules version**:
A counter the server increments on every rules edit that changes the rules; an edit to the rules already in place changes nothing. A rules confirmation names the version it confirms.
_Avoid_: rules hash

**Confirmation**:
A player's agreement to the current rules version, or to their own fleet. Any rules edit that changes the rules clears both rules confirmations; a confirmed fleet stays locked until the player unlocks it.
_Avoid_: ready

**Stale confirmation**:
A `CONFIRM_RULES` that names a rules version other than the current one, because the rules changed after the player saw them; it is refused with `STALE_RULES` and confirms nothing.

**Salvo mode**:
The rule (`isSalvoModeEnabled`) under which a turn fires as many targets as the shot allowance; standard mode is a salvo of size 1.
_Avoid_: volley, multi-shot

**Extra turn on hit**:
The rule (`isExtraTurnOnHitEnabled`, standard mode only) that gives the shooter another turn after any `HIT` or `SUNK`. It excludes salvo mode.
_Avoid_: consecutive turn, bonus turn

**Timeout action**:
What a turn that runs out of time does: `AUTO_RANDOM_SHOT` keeps the valid draft targets and fills the rest randomly; `PASS_TURN` discards the draft and passes the turn.

### Placement

**Fleet**:
The five ships each player places: carrier (5), battleship (4), cruiser (3), submarine (3), destroyer (2).
_Avoid_: navy

**Draft**:
A player's unconfirmed, freely changeable choice, synced to the server on every change: the ship layout during placement (0–5 ships), or the targets of the current turn before `FIRE`.
_Avoid_: selection, pending layout

**Dock**:
The list of the fleet's ships in the placement view, largest first; a ship tapped there becomes the selected ship, and a removed ship goes back to it.
_Avoid_: tray, palette

**Selected ship**:
The ship the next tap on the placement board puts or moves, with that cell as its start; "Rotate" and "Remove" act on it. It stays selected after it lands.
_Avoid_: active ship, ship in hand

**Placement deadline**:
The end of placement, `PLACEMENT_TIME_LIMIT_MS` after both players confirmed the rules. Auto-completion runs there unless both fleets were confirmed and the start countdown ended it first.
_Avoid_: placement timeout

**Start countdown**:
The delay of `min(START_COUNTDOWN_MS, time to deadline)` that runs once both fleets are confirmed; an unlock cancels it.

**Auto-completion**:
What the server does at the placement deadline: it completes every unconfirmed fleet with `completeFleet` and locks it.
_Avoid_: auto placement

**Dice roll**:
The server-side d6 roll for each player, ties re-rolled, that decides who starts; it is repeated every match.
_Avoid_: coin toss

**Starter**:
The seat the dice roll picks to fire first in a match: the higher die of the last round.
_Avoid_: first player, host

**Dice animation**:
The `DICE_ANIMATION_MS` after the dice roll while the clients show it. It is already the starter's turn; the first turn's timer starts at its end.

### Battle

**Match**:
One game in a room, from the dice roll to game over. A rematch starts a new match in the same room.
_Avoid_: game, round

**Board**:
One player's side of a match: their fleet and every shot the opponent has fired at it, oldest first. The owner sees those shots as incoming, the opponent as outgoing.
_Avoid_: grid (for a player's side), map

**Tracking board**:
The opponent's board as a player knows it (fog-of-war): their own shots, the ships they sank and, at game over, the revealed fleet. The UI labels it "Enemy waters", and the player's own board "My fleet".
_Avoid_: enemy board, radar

**Board toggle**:
The pair of buttons, "My fleet" and "Enemy waters", that picks the one board a narrow screen shows during battle. It follows the turn by itself, after the shot hold; a board picked by hand stays in front only until the next shot or turn brings its board forward. A wide screen shows both boards and no toggle.
_Avoid_: tabs, switcher

**Shot hold**:
The `SHOT_HOLD_MS` (1.5 s) after a `SHOT_RESOLVED` during which a narrow screen keeps the board the shot landed on in front, so both players see where it fell, before the next turn's board comes forward.
_Avoid_: shot delay

**Compact banner**:
The presence banner as it shows during the match: one row with "Grace is disconnected.", the forfeit countdown and "Pause" / "Resume", so the boards and "Fire" stay in view. The other phases show the full banner.
_Avoid_: mini banner, toast

**Cell name**:
How the UI names a cell: the row letter (`A`–`J`, top to bottom) followed by the column number (`1`–`10`, left to right), e.g. `B7` for `{ x: 6, y: 1 }`. The protocol always uses zero-based coordinates.
_Avoid_: cell ID, square

**Target**:
A cell of the tracking board picked to be fired at in the current turn. The turn's targets are its draft until "Fire" sends them with `FIRE`; with one shot allowed, a tap elsewhere moves the target.
_Avoid_: aim, crosshair

**Shot allowance**:
The number of targets a turn fires (`shotsAllowed`): 1 in standard mode; in salvo mode, `min(shooter's surviving ships, opponent's unshot cells)`.
_Avoid_: shot count

**Turn timer**:
The `turnTimeLimitSeconds` a turn lasts. It starts at the end of the dice animation and again with every turn, an extra turn after a hit included, and freezes with its time left while the match is paused. When it runs out, the timeout action plays the turn.
_Avoid_: shot clock

**Low time**:
The end of a countdown, where the client warns that it is running out: its last `LOW_TIME_MS` (10 seconds), or its last third when it is shorter than 30 seconds. It applies to the turn timer and the placement deadline.
_Avoid_: hurry-up

**Auto shot**:
A shot the server fires for a player when the turn times out under `AUTO_RANDOM_SHOT`: the draft's valid targets, the rest uniformly random among unshot cells. It is resolved and sent like a fired shot.
_Avoid_: AI shot

**AFK**:
A turn that ended on its timer instead of a `FIRE`. Every one increments the player's AFK counter; the player's own `FIRE` resets it, a draft does not. The timeout that brings the counter to `MAX_CONSECUTIVE_AFK_TURNS` (3) ends the match instead of playing the turn (a forfeit, or abandoned when both are AFK).
_Avoid_: idle, inactive

**Pause**:
The frozen state of a match in progress, entered automatically when a player goes away: the turn timer stops with its remaining time. Only the connected player may resume or pause again while the opponent is away; the forfeit clock keeps running.
_Avoid_: suspend

**Forfeit**:
Losing by absence. In a match it ends the match: `AFK_FORFEIT` when a player reaches `MAX_CONSECUTIVE_AFK_TURNS` (unless both are AFK), `DISCONNECT_FORFEIT` when a player stays away for `DISCONNECT_FORFEIT_MS`. Before the match, a player away that long loses only their seat, which is freed for someone else.
_Avoid_: walkover

**Surrender**:
A player's own decision to end a match in progress, through `SURRENDER` or `LEAVE_ROOM`: the other player wins, and both keep their seats ([ADR-0116](docs/adr/0116-surrender-keeps-the-seat.md)).
_Avoid_: resign, concede, quit

**Abandoned**:
The end of a match in which both players are AFK; it has no winner.

**Time limit**:
The end of a match `MAX_MATCH_MS` (90 minutes) after it started, pauses included (`TIME_LIMIT`, [ADR-0141](docs/adr/0141-match-time-limit.md)). The player with more hits, the cells of the opponent's fleet they have fired at, wins; equal hits are a draw, with no winner.
_Avoid_: timeout (that is a turn's), abandoned (for a draw)

**Room age**:
The time since a room was created, never reset ([ADR-0142](docs/adr/0142-room-age.md)). A match that ends once it reaches `MAX_ROOM_AGE_MS` (3 hours) offers no rematch, and from then on the room never waits for a new opponent: a freed seat closes it with `ROOM_AGE`.
_Avoid_: room TTL

**Rematch choice**:
What each player picks at game over: `SAME_RULES` ("Play again"), `CHANGE_RULES` ("Change rules") or `LEAVE`. The first two are kept, and may change, until both players have chosen while both are connected; `CHANGE_RULES` wins over `SAME_RULES`. `LEAVE` frees the seat at once.
_Avoid_: replay

**Leave guard**:
The client's check before the room page is left ([ADR-0117](docs/adr/0117-leave-guard.md), [ADR-0126](docs/adr/0126-leaving-the-page-at-game-over.md), `leave-guard.ts`): the header's link home, the browser's Back button, "Leave room" at game over and another room's link in the same tab all pass through it. During the match it asks to surrender first; at game over it sends `LEAVE_ROOM` without asking, which is the `LEAVE` rematch choice, and goes on after the ack or `ACK_TIMEOUT_MS`. If that `LEAVE_ROOM` gets no answer, the page goes home all the same and forgets the room's session, so the seat reads as away, as after a closed tab. Closing the tab or reloading is no navigation: the guard does not run.
_Avoid_: exit prompt, leave dialog

**Last result**:
The line on the waiting screen that keeps the finished match readable for the player left behind after an opponent left at game over: "You won the last match.", "You lost the last match." or "The last match was abandoned.", then the reason ([ADR-0126](docs/adr/0126-leaving-the-page-at-game-over.md), `lobby.text.ts`).
_Avoid_: match summary, scoreboard

### Protocol

**Snapshot**:
The full per-player view of a room (`STATE`, `PlayerStateSnapshot`) that the server pushes after every change and on (re)connect; the client's source of truth.
_Avoid_: delta, state update

**Fog-of-war**:
The rule that each client receives only its own fleet and the shot history; the opponent's fleet is revealed at game over.

**Payload guard**:
A hand-written check in `core/validation.ts` that every client→server payload passes before room logic sees it; it returns a normalized copy, and a failure is `INVALID_PAYLOAD`. It checks shape only, never room state.
_Avoid_: schema, validator (`validateRules` and placement validation check the domain, not the shape)

**Protocol version**:
The `PROTOCOL_VERSION` constant, bumped on any breaking protocol change and checked in the Socket.io handshake; a mismatched client is told to reload.

**Foreign origin**:
A browser `Origin` that `ALLOWED_ORIGINS` does not match; it gets `403` on HTTP and a refused Socket.io handshake. Requests without an `Origin` are allowed.

### Connection

**Close reason**:
Why the client's connection ended in a way Socket.io does not retry by itself (`CLOSE_REASONS`): an outdated page (`PROTOCOL_MISMATCH`), the seat taken by a newer connection (`SESSION_REPLACED`), a server restart (`SERVER_SHUTDOWN`), another refused handshake, or a disconnect by the server. It picks the status line or the connection screen.
_Avoid_: disconnect reason (Socket.io's own value)

**Refused seat**:
A stored seat whose session the server answered with `SESSION_INVALID`. The room page explains it as one of the `SEAT_LOSSES`: the server restarted, the room closed, the seat was given up, or the cause is unknown.
_Avoid_: kicked, lost session

### Hosting

**Spin-down**:
Render stopping the free instance after 15 minutes without inbound traffic; every room in memory is lost.
_Avoid_: sleep, shutdown

**Cold start**:
The wait while Render brings a spun-down instance back up (about 24 s measured); the client polls `/health` until it answers.
_Avoid_: spin-up

### Delivery

**Milestone**:
One step of the roadmap, M0–M5, that ends deployed and playable on the production URLs. The roadmap calls the same steps phases 0–5.
_Avoid_: phase (reserved for the room phase), sprint

**Review & consolidation**:
The last issue of every milestone: analysis of `main`, triage, small themed PRs, then a production re-measure and a retro.
