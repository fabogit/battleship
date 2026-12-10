# Domain

The domain lives in `packages/core`; each section covers one of its modules: `constants.ts`, `types.ts`, `rules.ts`, `random.ts`, `placement.ts` and `engine.ts`.

## Constants

| Constant                       | Value                               | Notes                                                                                                                                                                                                                         |
| ------------------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PROTOCOL_VERSION`             | `9`                                 | Bumped on any breaking protocol change                                                                                                                                                                                        |
| `BOARD_SIZE`                   | `10`                                |                                                                                                                                                                                                                               |
| `PLACEMENT_TIME_LIMIT_MS`      | `60_000`                            | Re-evaluate after mobile playtesting                                                                                                                                                                                          |
| `START_COUNTDOWN_MS`           | `5_000`                             | Capped by remaining placement time                                                                                                                                                                                            |
| `DICE_ANIMATION_MS`            | `3_000`                             | Delay before the first turn timer starts                                                                                                                                                                                      |
| `MAX_CONSECUTIVE_AFK_TURNS`    | `3`                                 | Fixed, not negotiable                                                                                                                                                                                                         |
| `DISCONNECT_FORFEIT_MS`        | `180_000`                           | Max absence of a seated player, in any phase but `GAME_OVER`; with `GAME_OVER_TTL_MS`, bounds a room nobody sits in, which must close before Render's 15 min spin-down ([ADR-0073](adr/0073-room-lifecycle-with-forfeits.md)) |
| `GAME_OVER_TTL_MS`             | `120_000`                           | Room in `GAME_OVER` without a resolved rematch, counted from the end of the match; choices do not restart it ([ADR-0123](adr/0123-rematch-choices-and-leave.md))                                                              |
| `WAITING_TTL_MS`               | `600_000`                           | Room in `WAITING_FOR_OPPONENT` that nobody joins, counted from each entry into that phase, its player connected or not ([ADR-0096](adr/0096-waiting-ttl.md))                                                                  |
| `NEGOTIATION_TTL_MS`           | `600_000`                           | Room in `RULES_NEGOTIATION` whose players have not both confirmed, counted from each entry into that phase; edits and confirmations do not restart it ([ADR-0102](adr/0102-negotiation-ttl.md))                               |
| `MAX_MATCH_MS`                 | `5_400_000`                         | 90 min from the entry into `IN_PROGRESS`, pauses included; the match then ends `TIME_LIMIT`, won on hits or drawn ([ADR-0141](adr/0141-match-time-limit.md))                                                                  |
| `MAX_ROOM_AGE_MS`              | `10_800_000`                        | 3 h from the room's creation, never reset; a match that ends later offers no rematch, and the room never waits again ([ADR-0142](adr/0142-room-age.md))                                                                       |
| `NICKNAME_MAX_LENGTH`          | `20`                                | Trimmed, non-empty, rendered as text only; counted in UTF-16 code units, like HTML `maxlength`                                                                                                                                |
| `ROOM_ID_LENGTH`               | `8`                                 | Characters in a room id                                                                                                                                                                                                       |
| `ROOM_ID_ALPHABET`             | `'23456789abcdefghjkmnpqrstuvwxyz'` | Digits and lowercase letters without `0`, `1`, `i`, `l`, `o`                                                                                                                                                                  |
| `MAX_ROOMS`                    | `50`                                | Rooms open at once; new rooms rejected with `SERVER_FULL` above this                                                                                                                                                          |
| `RATE_LIMIT_EVENTS_PER_SECOND` | `20`                                | Per socket, in any one-second window; further events → `RATE_LIMITED`                                                                                                                                                         |
| `SESSION_STORE_TTL_MS`         | `86_400_000`                        | Client-side expiry of stored credentials                                                                                                                                                                                      |

## Domain types

Each closed set of strings is an `as const` object, and its type is derived from it; code names a value through the object (`SEATS.P1`), never as a bare literal ([Code conventions](development.md#code-conventions), [ADR-0043](adr/0043-named-constants.md)).

```typescript
export type Coordinate = {
  readonly x: number; // integer, 0 ≤ x < BOARD_SIZE
  readonly y: number; // integer, 0 ≤ y < BOARD_SIZE
};

export const SHIP_TYPES = {
  CARRIER: 'CARRIER',
  BATTLESHIP: 'BATTLESHIP',
  CRUISER: 'CRUISER',
  SUBMARINE: 'SUBMARINE',
  DESTROYER: 'DESTROYER',
} as const;
export type ShipType = (typeof SHIP_TYPES)[keyof typeof SHIP_TYPES];

export const SHIP_LENGTH: Readonly<Record<ShipType, number>> = {
  CARRIER: 5,
  BATTLESHIP: 4,
  CRUISER: 3,
  SUBMARINE: 3,
  DESTROYER: 2,
};

export const FLEET: readonly ShipType[] = [
  SHIP_TYPES.CARRIER,
  SHIP_TYPES.BATTLESHIP,
  SHIP_TYPES.CRUISER,
  SHIP_TYPES.SUBMARINE,
  SHIP_TYPES.DESTROYER,
];

export const ORIENTATIONS = {
  HORIZONTAL: 'HORIZONTAL', // towards larger x
  VERTICAL: 'VERTICAL', // towards larger y
} as const;
export type Orientation = (typeof ORIENTATIONS)[keyof typeof ORIENTATIONS];

/** What the client sends: the server never trusts client-computed coordinates. */
export interface ShipPlacement {
  readonly type: ShipType;
  readonly start: Coordinate;
  readonly orientation: Orientation;
}

/** Derived by core from a ShipPlacement. */
export interface PlacedShip extends ShipPlacement {
  readonly coordinates: readonly Coordinate[];
}

export type TurnTimeLimitSeconds = 15 | 30 | 60 | 120;

export const TIMEOUT_ACTIONS = {
  AUTO_RANDOM_SHOT: 'AUTO_RANDOM_SHOT',
  PASS_TURN: 'PASS_TURN',
} as const;
export type TimeoutAction = (typeof TIMEOUT_ACTIONS)[keyof typeof TIMEOUT_ACTIONS];

/** Invariant: isSalvoModeEnabled && isExtraTurnOnHitEnabled is invalid. */
export interface GameRules {
  readonly isExtraTurnOnHitEnabled: boolean;
  readonly areAdjacentShipsAllowed: boolean;
  readonly turnTimeLimitSeconds: TurnTimeLimitSeconds;
  readonly isSalvoModeEnabled: boolean;
  readonly timeoutAction: TimeoutAction;
}

export const SHOT_OUTCOMES = {
  MISS: 'MISS',
  HIT: 'HIT',
  SUNK: 'SUNK',
} as const;
export type ShotOutcome = (typeof SHOT_OUTCOMES)[keyof typeof SHOT_OUTCOMES];

export interface ShotResult {
  readonly coordinate: Coordinate;
  readonly outcome: ShotOutcome;
  readonly sunkShip?: PlacedShip; // present only when outcome is SUNK
}

export const SEATS = {
  P1: 'P1', // creator
  P2: 'P2', // joiner
} as const;
export type Seat = (typeof SEATS)[keyof typeof SEATS];

export const ROOM_PHASES = {
  WAITING_FOR_OPPONENT: 'WAITING_FOR_OPPONENT',
  RULES_NEGOTIATION: 'RULES_NEGOTIATION',
  PLACEMENT: 'PLACEMENT',
  IN_PROGRESS: 'IN_PROGRESS',
  GAME_OVER: 'GAME_OVER',
} as const;
export type RoomPhase = (typeof ROOM_PHASES)[keyof typeof ROOM_PHASES];

export const GAME_OVER_REASONS = {
  FLEET_DESTROYED: 'FLEET_DESTROYED',
  SURRENDER: 'SURRENDER',
  AFK_FORFEIT: 'AFK_FORFEIT',
  DISCONNECT_FORFEIT: 'DISCONNECT_FORFEIT',
  ABANDONED: 'ABANDONED', // both players AFK — no winner
  TIME_LIMIT: 'TIME_LIMIT', // MAX_MATCH_MS ran out: more hits wins, equal hits a draw with no winner (ADR-0141)
} as const;
export type GameOverReason = (typeof GAME_OVER_REASONS)[keyof typeof GAME_OVER_REASONS];

export const REMATCH_CHOICES = {
  SAME_RULES: 'SAME_RULES',
  CHANGE_RULES: 'CHANGE_RULES',
  LEAVE: 'LEAVE',
} as const;
export type RematchChoice = (typeof REMATCH_CHOICES)[keyof typeof REMATCH_CHOICES];
export type RecordedRematchChoice = Exclude<RematchChoice, typeof REMATCH_CHOICES.LEAVE>; // kept until the rematch resolves; LEAVE frees the seat at once (ADR-0123)

export const ROOM_CLOSED_REASONS = {
  WAITING_TTL: 'WAITING_TTL', // nobody joined within WAITING_TTL_MS
  NEGOTIATION_TTL: 'NEGOTIATION_TTL', // the rules not confirmed by both within NEGOTIATION_TTL_MS (ADR-0102)
  GAME_OVER_TTL: 'GAME_OVER_TTL', // GAME_OVER_TTL_MS after the match
  SERVER_ERROR: 'SERVER_ERROR', // the server failed after a change was stored (ADR-0105)
  ROOM_AGE: 'ROOM_AGE', // past MAX_ROOM_AGE_MS, the room would have waited for a new opponent (ADR-0142)
} as const; // sent with ROOM_CLOSED (ADR-0097)
export type RoomClosedReason = (typeof ROOM_CLOSED_REASONS)[keyof typeof ROOM_CLOSED_REASONS];
```

## Rules

- `DEFAULT_RULES`: no extra turn on hit, adjacency not allowed, 30 s turns, no salvo, `AUTO_RANDOM_SHOT`.
- `validateRules(rules)`: checks whether a match can be played with a well-formed `GameRules`. It returns `{ ok: true }` or `{ ok: false, reason }`, the first of `RULES_VIOLATIONS` that applies; the server logs the reason and never sends it, as with the placement and target violations.
  - `SALVO_WITH_EXTRA_TURN`: salvo and extra turn on hit are exclusive ([ADR-0010](adr/0010-salvo-vs-extra-turn.md)). Salvo on its own and extra turn on hit on its own are both playable; #32 dropped the refusal of salvo, `SALVO_NOT_IMPLEMENTED` ([ADR-0112](adr/0112-salvo-shot-allowance.md)).
  - The rules screen offers both and disables the one that is off while the other is on ([Client: Rules screen](client.md#rules-screen), [ADR-0119](adr/0119-salvo-extra-turn-exclusion.md)); the server refuses both together from any client that sends them. Field types and enum membership are checked earlier by the `UPDATE_RULES` guard (`INVALID_PAYLOAD`, [Payload validation](protocol.md#payload-validation)).

## Randomness

Decision: [ADR-0030](adr/0030-random-number-generation.md).

```typescript
export interface Rng {
  nextInt(maxExclusive: number): number; // uniform integer in [0, maxExclusive)
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[]; // new array, input untouched
}

export function createSeededRng(seed: number): Rng; // tests
export function createCryptoRng(): Rng; // production
```

- **Injection:** placement, dice and auto shots take an `Rng`; nothing in core or in the server's room logic calls `Math.random()`. The server and the client create one `createCryptoRng()` each; tests pass `createSeededRng(seed)`.
- **Seeded generator:** sfc32 (128-bit state, period ≥ 2^32). The seed is an integer from 0 to 2^32 − 1, used as in PractRand: `a = 0`, `b = seed`, `c = 0`, counter `1`, then 12 outputs discarded. The same seed gives the same sequence on every platform; a test pins the first outputs of seeds `0` and `42`. Any other seed (negative, fractional, too large, `NaN`) throws a `RangeError`.
- **Production generator:** `globalThis.crypto.getRandomValues`, one 32-bit word per draw, available in browsers and in the Node runtime without imports. `createCryptoRng()` throws if the platform lacks it. Core declares the one method it needs instead of loading DOM or Node types.
- **`nextInt(maxExclusive)`:** rejection sampling over 32-bit words. With `limit = 2^32 − (2^32 mod maxExclusive)`, words `≥ limit` are redrawn and the rest return `word mod maxExclusive`, so every result is equally likely. `maxExclusive` must be an integer from 1 to 2^32, otherwise `RangeError`.
- **`pick(items)`:** `items[nextInt(items.length)]`; throws a `RangeError` on an empty array.
- **`shuffle(items)`:** Fisher–Yates on a copy. Each permutation is equally likely and the input is never mutated.

## Placement

Decision: [ADR-0032](adr/0032-fleet-placement.md).

```typescript
export const PLACEMENT_VIOLATIONS = {
  OUT_OF_BOUNDS: 'OUT_OF_BOUNDS',
  DUPLICATE_TYPE: 'DUPLICATE_TYPE',
  OVERLAP: 'OVERLAP',
  ADJACENT_SHIPS: 'ADJACENT_SHIPS',
  INCOMPLETE_FLEET: 'INCOMPLETE_FLEET',
} as const;
export type PlacementViolation = (typeof PLACEMENT_VIOLATIONS)[keyof typeof PLACEMENT_VIOLATIONS];
export type PlacementValidation =
  | { readonly ok: true; readonly ships: readonly PlacedShip[] } // derived, in input order
  | { readonly ok: false; readonly reason: PlacementViolation; readonly shipIndex: number | null };

export function toPlacedShip(placement: ShipPlacement): PlacedShip;
export function validateDraft(ships: readonly ShipPlacement[], rules: GameRules): PlacementValidation; // 0–5 ships
export function validateFleet(ships: readonly ShipPlacement[], rules: GameRules): PlacementValidation; // all 5
export function generateRandomFleet(rules: GameRules, rng: Rng): PlacedShip[]; // FLEET order
export function completeFleet(draft: readonly ShipPlacement[], rules: GameRules, rng: Rng): PlacedShip[]; // FLEET order
```

- **Board axes:** `(0, 0)` is the top-left cell; `x` is the column, `y` the row. A ship extends from `start` towards larger `x` (`HORIZONTAL`) or larger `y` (`VERTICAL`).
- **Derivation:** `toPlacedShip` computes the `SHIP_LENGTH[type]` cells from `start` + `orientation`, never from cells the client computed. The `UPDATE_PLACEMENT` guard already refuses a `coordinates` field; `toPlacedShip` ignores one anyway, so a `PlacedShip` passed back in is re-derived. Linearity and length are therefore right by construction.
- **Rules**, checked ship by ship in input order, in this order:
  - **Bounds** (`OUT_OF_BOUNDS`): every derived coordinate is a cell of the board (integers from `0` to `BOARD_SIZE − 1`, the same check as the shot engine's). On the server `start` is already on the board, so this catches ships running off the right or bottom edge.
  - **Uniqueness** (`DUPLICATE_TYPE`): each `ShipType` appears at most once.
  - **Overlap** (`OVERLAP`): no cell shared between ships.
  - **Adjacency** (`ADJACENT_SHIPS`): when `areAdjacentShipsAllowed === false`, no two ships may touch horizontally, vertically or diagonally.
- **Partial layouts** (0–5 ships) are valid drafts if each ship satisfies the rules above (`validateDraft`). A fleet to confirm must also hold every ship type (`validateFleet`, otherwise `INCOMPLETE_FLEET`, checked last).
- **Validation result:** `ok: true` carries the derived ships, which the server stores and sends back in `placement.myShips`. `ok: false` names the first rule broken and the input index of the ship that broke it: for `OVERLAP` and `ADJACENT_SHIPS` the later of the two ships, `null` for `INCOMPLETE_FLEET`. The server answers `INVALID_PLACEMENT` and logs the reason; the client never sees it.
- **Boundary with the payload guards:** the `UPDATE_PLACEMENT` guard runs first and answers `INVALID_PAYLOAD` for whatever no room could accept: a malformed or extra property, an unknown `type` or `orientation`, a `start` off the board, more than 5 entries ([Payload validation](protocol.md#payload-validation), [ADR-0031](adr/0031-payload-guard-strictness.md)). `placement.ts` repeats none of that and checks only the rules above, which depend on the ship lengths, the other ships and `areAdjacentShipsAllowed`. It still handles any `ShipPlacement` with a known `type` (a negative `start` is `OUT_OF_BOUNDS`), so the client can call it before sending. An unknown `type` is the guard's alone to refuse: `placement.ts` would derive a ship with no cells, and `validateFleet`, which counts ships, would count it.
- **`generateRandomFleet(rules, rng)`:** backtracking search producing a complete valid fleet. Used by the client "Randomize" button and by the server as a fallback.
  - Ships are placed in `FLEET` order, largest first. For each ship, every on-board position that fits the ships already placed is listed, shuffled with `rng` and tried in turn; when the remaining ships cannot follow, the choice is undone and the next position is tried.
  - The search is exhaustive over a finite tree, so it always terminates, and a complete fleet fits a 10×10 board under either adjacency setting, so it always succeeds. In practice it never backtracks: over 100,000 seeds per setting it placed exactly 5 ships every time, in about 0.5 ms.
  - All draws come from `rng`, so the same seed gives the same fleet. Fleets are not uniformly distributed over all possible layouts; nothing in the game needs that.
- **`completeFleet(draft, rules, rng)`:** keeps the draft's ships and places the missing ones with the same search. It discards the draft and calls `generateRandomFleet` when:
  - the draft is invalid (the server never stores one, but the deadline must still produce a fleet);
  - the remaining ships cannot fit (possible when adjacency is forbidden, e.g. when the other four ships leave no 5 free cells in a row or column for the carrier);
  - the search places more than 1,000 ships, backtracked ones included. Over 200,000 random valid drafts with adjacency forbidden, completion never needed more than 6; the limit only bounds a pathological draft to a few milliseconds.
- **Return order:** `generateRandomFleet` and `completeFleet` return `PlacedShip[]` in `FLEET` order (`CARRIER` … `DESTROYER`), whatever the draft order, so equal fleets compare equal. Validation keeps input order, so `shipIndex` points into what the client sent.
- All randomness goes through an injected `Rng` ([Randomness](#randomness)) so tests are deterministic with a fixed seed.

## Shot engine

Decisions: [ADR-0002](adr/0002-who-starts.md) (who starts), [ADR-0033](adr/0033-turn-resolution.md) (turn resolution), [ADR-0034](adr/0034-shot-history.md) (shot history), [ADR-0112](adr/0112-salvo-shot-allowance.md) (salvo shot allowance), [ADR-0113](adr/0113-every-salvo-target-resolves.md) (salvo resolution).

```typescript
export interface Board {
  readonly ships: readonly PlacedShip[];
  readonly shots: readonly ShotResult[]; // fired at this board, oldest first, each cell once
}
export interface Battle {
  readonly boards: Readonly<Record<Seat, Board>>; // each seat's own board
  readonly currentTurn: Seat; // fires next
}

export const TARGET_VIOLATIONS = {
  WRONG_TARGET_COUNT: 'WRONG_TARGET_COUNT',
  OUT_OF_BOUNDS: 'OUT_OF_BOUNDS',
  DUPLICATE_TARGET: 'DUPLICATE_TARGET',
  ALREADY_TARGETED: 'ALREADY_TARGETED',
} as const;
export type TargetViolation = (typeof TARGET_VIOLATIONS)[keyof typeof TARGET_VIOLATIONS];
export type TargetValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: TargetViolation; readonly targetIndex: number | null };
export type TurnResolution =
  | { readonly ok: true; readonly results: readonly ShotResult[]; readonly battle: Battle; readonly winner: Seat | null }
  | { readonly ok: false; readonly reason: TargetViolation; readonly targetIndex: number | null };

export function shotsAllowed(battle: Battle, rules: GameRules): number;
export function countSurvivingShips(board: Board): number;
export function countHits(board: Board): number; // ship cells fired at on this board: the TIME_LIMIT score (ADR-0141)
export function validateTargets(targets: readonly Coordinate[], shots: readonly ShotResult[], count: number): TargetValidation;
export function resolveTurn(battle: Battle, targets: readonly Coordinate[], rules: GameRules): TurnResolution;
export function randomTargets(battle: Battle, count: number, rng: Rng, excluded?: readonly Coordinate[]): Coordinate[];
export function autoShotTargets(battle: Battle, draft: readonly Coordinate[], count: number, rng: Rng): Coordinate[];
export function rollDice(rng: Rng): DiceRolledPayload; // the protocol's DICE_ROLLED payload
```

- **Who starts** (`rollDice`): a d6 per seat, `P1`'s die drawn first, both rolled again while they show the same face; the seat with the higher face in the last round fires first. It returns every round, the ties first, and the `starter`, as `DICE_ROLLED` carries them ([Server: Placement](server.md#placement), [ADR-0092](adr/0092-dice-roll-at-match-start.md)). Two draws per round, so the same seed gives the same rounds; it ends after one round five times in six.
- **Unified model:** every turn fires a list of targets. Standard mode is a salvo of size 1.
- **State:** a `Battle` holds each seat's own `Board` (its fleet and the opponent's shots at it) and `currentTurn`, the seat that fires next. The shots on a board are the snapshot's lists as they are: the owner's `incomingShots`, the opponent's `outgoingShots`. Hits and sinks are derived from the shot coordinates and the fleet, never from the stored outcomes.
- **Shots allowed per turn** (`shotsAllowed`, [ADR-0112](adr/0112-salvo-shot-allowance.md)): standard → `1`; salvo → `min(shooter's surviving ships, opponent's unshot cells)`.
  - The shooter is `battle.currentTurn`: the ships come from the shooter's own board, the unshot cells from the opponent's. The count depends on the battle only, so both seats' snapshots carry the shooter's allowance ([Protocol: Snapshot](protocol.md#snapshot)).
  - It shrinks as the shooter's ships sink (5 → 4 → … → 1). The unshot cells cap it near the end, so the count never exceeds what `randomTargets` can draw: without the cap, an auto shot would throw a `RangeError` and the room would close with `SERVER_ERROR`. While the match goes on both counts are at least 1.
- **Surviving ships** (`countSurvivingShips`): the ships of a board's fleet with at least one cell not shot, from `0` to the fleet's size. A ship is sunk when every one of its cells is among the board's shots; that one rule (the internal `isShipSunk`) gives the `SUNK` results, the winner and the salvo allowance.
- **Target constraints** (`validateTargets`), checked in this order, the first broken one reported:
  - **Count** (`WRONG_TARGET_COUNT`): exactly `shotsAllowed` targets. `targetIndex` is `null`.
  - Then per target, in input order:
    - **On-board** (`OUT_OF_BOUNDS`): integers from `0` to `BOARD_SIZE − 1` on both axes.
    - **No duplicates within the turn** (`DUPLICATE_TARGET`): `targetIndex` is the later of the two.
    - **Never previously targeted** (`ALREADY_TARGETED`): no cell already in the board's shots, hit or miss.
  - It needs only the shots, not the fleet, so the client can run it on its `outgoingShots` before firing.
- **Boundary with the payload guards:** the `FIRE` guard runs first and answers `INVALID_PAYLOAD` for whatever no turn could accept: a malformed or extra property, a non-integer or off-board coordinate, no target, more than `FLEET.length` targets ([Payload validation](protocol.md#payload-validation), [ADR-0031](adr/0031-payload-guard-strictness.md)). The constraints above depend on the turn and belong to the engine; the server maps a rejection to `INVALID_TARGETS` and logs the reason, which the client never sees. The engine still checks the bounds itself, so any caller is safe.
- **Resolution** (`resolveTurn`): validates the targets against `battle.currentTurn`'s opponent board, then resolves them in input order, each target seeing the hits of the ones before it. A target on no ship is `MISS`; on a ship is `HIT`, or `SUNK` when it leaves the ship with no intact cell, and a `SUNK` result carries the whole `PlacedShip` in `sunkShip`. Two targets on one ship in one salvo give `HIT` then `SUNK`. Every target resolves, even after one has sunk the last ship (the rest can only miss), so there is one result per target. Victory is checked once, after the last target: `winner` is the shooter when every ship of the opponent's fleet is sunk (`FLEET_DESTROYED`), `null` otherwise ([ADR-0113](adr/0113-every-salvo-target-resolves.md)). The results go to `SHOT_RESOLVED` as they are, and are appended to the opponent's board.
- **Next turn**, set in the returned `battle.currentTurn`:
  - `isExtraTurnOnHitEnabled` (standard mode only): any `HIT`/`SUNK`, including from an auto shot, gives the same player another turn with a fresh timer. A salvo turn never earns one, whatever the flag says.
  - Otherwise the turn passes to the opponent.
  - When the turn has a winner there is no next turn, and `currentTurn` stays the shooter's.
- **Purity:** every function returns new values and never mutates its input; the new `Battle` shares the board the turn did not touch. A rejected turn leaves the battle as it was.
- **Auto shots** (`randomTargets`): `count` distinct cells of the opponent's board that were never shot, uniformly random (every set of cells, in every order, equally likely; no hunting AI). The unshot cells are listed row by row and shuffled with the injected `Rng` ([Randomness](#randomness)), so the same battle and seed give the same targets. `excluded` leaves more cells out besides the shot ones. `count` is normally `shotsAllowed`; anything but an integer from 0 to the number of cells left throws a `RangeError`.
- **Timed-out turns** (`autoShotTargets`, the `AUTO_RANDOM_SHOT` timeout action, [ADR-0100](adr/0100-timeout-actions.md)): the draft's targets that are still valid (on the board, never shot, not repeated), in draft order and up to `count`, then `randomTargets` for the rest, with the kept cells excluded. The result passes `resolveTurn` when `count` is `shotsAllowed`. In salvo a partial draft is kept and filled up to the allowance.
