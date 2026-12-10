// The room bounds over real sockets (#133): the match time limit (ADR-0141) ends every scripted or idle pattern within
// MAX_MATCH_MS, and the room age (ADR-0142) ends rematch chains and LEAVE/JOIN loops, while an honest match plays on
// as before (docs/server.md#room-lifecycle).

import {
  CLIENT_EVENTS,
  DEFAULT_RULES,
  DICE_ANIMATION_MS,
  DISCONNECT_FORFEIT_MS,
  ERROR_CODES,
  GAME_OVER_REASONS,
  GAME_OVER_TTL_MS,
  MAX_MATCH_MS,
  MAX_ROOM_AGE_MS,
  REMATCH_CHOICES,
  ROOM_CLOSED_REASONS,
  ROOM_PHASES,
  SEATS,
  SERVER_EVENTS,
  TIMEOUT_ACTIONS,
  WAITING_TTL_MS,
  type Coordinate,
  type GameRules,
  type PlayerStateSnapshot,
  type RoomClosedPayload,
  type Seat,
} from '@battleship/core';
import { afterEach, describe, expect, it } from 'vitest';

import {
  clock,
  drop,
  NOW,
  P1_FLEET_SEED,
  P2_FLEET_SEED,
  placedFleet,
  player,
  playToVictory,
  rooms,
  seatedPlayers,
  send,
  start,
  startedMatch,
  stop,
  waterOf,
  type Inbox,
  type Player,
} from './socket-harness.js';

afterEach(stop);

/** The longest turns, and a timed-out turn passes: the slowest match a script can play (ADR-0141). */
const SLOW_RULES: GameRules = { ...DEFAULT_RULES, turnTimeLimitSeconds: 120, timeoutAction: TIMEOUT_ACTIONS.PASS_TURN };

/** The shortest turns, and a timed-out turn passes: the shortest idle match, ABANDONED at the fifth timeout. */
const FAST_RULES: GameRules = { ...DEFAULT_RULES, turnTimeLimitSeconds: 15, timeoutAction: TIMEOUT_ACTIONS.PASS_TURN };

/** The time a long chain of matches takes to run on real sockets is far above vitest's default. */
const LONG_TEST_MS = 60_000;

/** When the room of every test was created: the first room of a server whose clock starts at `NOW`. */
const CREATED_AT = NOW;

/**
 * Reads past every event until one with the given name whose payload matches; a test that expects an event that never
 * comes times out.
 * @param inbox The player's inbox.
 * @param event The event to stop at.
 * @param matches Whether the payload is the one wanted; any payload by default.
 * @returns Its payload.
 */
async function skipTo<T>(inbox: Inbox, event: string, matches: (payload: T) => boolean = () => true): Promise<T> {
  for (;;) {
    const message = await inbox.next();
    if (message.event === event && matches(message.payload as T)) {
      return message.payload as T;
    }
  }
}

/** Reads past every event until the `STATE` of a game over, and returns it. */
function gameOverState(inbox: Inbox): Promise<PlayerStateSnapshot> {
  return skipTo<PlayerStateSnapshot>(inbox, SERVER_EVENTS.STATE, (state) => state.gameOver !== null);
}

/** Reads past every event until `ROOM_CLOSED`, and returns it. */
function roomClosed(inbox: Inbox): Promise<RoomClosedPayload> {
  return skipTo<RoomClosedPayload>(inbox, SERVER_EVENTS.ROOM_CLOSED);
}

/**
 * The room's state, which must be in battle.
 * @param roomId The room.
 * @returns Its battle state.
 */
function battleOf(roomId: string) {
  const room = rooms.get(roomId);
  if (room?.phase !== ROOM_PHASES.IN_PROGRESS) {
    expect.fail(`room in ${String(room?.phase)}, not IN_PROGRESS`);
  }
  return room;
}

/**
 * Hands out the cells of a list one by one, so no cell is fired at twice.
 * @param cells The cells, in firing order.
 * @returns The next cell at each call.
 */
function targets(cells: readonly Coordinate[]): () => Coordinate {
  let next = 0;
  return () => {
    const cell = cells[next++];
    if (cell === undefined) {
      expect.fail('no target left');
    }
    return cell;
  };
}

/**
 * Lets the match's idle turns time out, then both players choose `SAME_RULES`, until a game over for which `stopAt`
 * holds; nobody places a ship, so each match starts at the placement deadline and ends `ABANDONED`.
 * @param p1 Seat `P1`.
 * @param p2 Seat `P2`.
 * @param roomId Their room, in battle or at game over.
 * @param stopAt Whether to stop at this game over, before any choice.
 * @returns The time of each game over, the last one included.
 */
async function idleRematches(
  p1: Player,
  p2: Player,
  roomId: string,
  stopAt: (room: { readonly isRematchOffered: boolean }, at: number) => boolean,
): Promise<number[]> {
  const endedAt: number[] = [];
  for (;;) {
    const room = rooms.get(roomId);
    if (room?.phase !== ROOM_PHASES.GAME_OVER) {
      expect(room).toBeDefined();
      clock.advance(1_000);
      continue;
    }
    endedAt.push(clock.now());
    expect(room.reason).toBe(GAME_OVER_REASONS.ABANDONED);
    if (stopAt(room, clock.now())) {
      return endedAt;
    }
    for (const from of [p1, p2]) {
      expect(await send(from, CLIENT_EVENTS.REMATCH_CHOICE, { choice: REMATCH_CHOICES.SAME_RULES })).toEqual({
        ok: true,
      });
    }
    expect(rooms.get(roomId)?.phase).toBe(ROOM_PHASES.PLACEMENT);
  }
}

describe('the match time limit (ADR-0141)', () => {
  it('ends the scripted pattern (two timeouts, then a shot just before the deadline) TIME_LIMIT at MAX_MATCH_MS', async () => {
    await start();
    const { p1, p2, roomId } = await startedMatch(SLOW_RULES);
    const matchEndsAt = battleOf(roomId).matchEndsAt;
    expect(matchEndsAt).toBe(clock.now() + MAX_MATCH_MS);
    const water = {
      P1: targets(waterOf(placedFleet(P2_FLEET_SEED))),
      P2: targets(waterOf(placedFleet(P1_FLEET_SEED))),
    };
    const players: Record<Seat, Player> = { P1: p1, P2: p2 };
    let shots = 0;
    for (;;) {
      const battle = battleOf(roomId);
      const seat = battle.battle.currentTurn;
      // Never above MAX_AFK_TURNS − 1: a third timeout in a row would forfeit, so the script fires instead.
      const turnEndsAt = battle.turnTimerStartsAt + battle.turnTimeLeftMs;
      const nextAt = battle.afkCount[seat] === 2 ? turnEndsAt - 1 : turnEndsAt;
      if (nextAt >= matchEndsAt) {
        break;
      }
      clock.advance(nextAt - clock.now());
      if (battle.afkCount[seat] === 2) {
        expect(await send(players[seat], CLIENT_EVENTS.FIRE, { targets: [water[seat]()] })).toEqual({ ok: true });
        shots++;
      }
    }
    expect(shots).toBeGreaterThan(0);
    clock.advance(matchEndsAt - 1 - clock.now());
    expect(rooms.get(roomId)?.phase).toBe(ROOM_PHASES.IN_PROGRESS);
    clock.advance(1);
    for (const { inbox } of [p1, p2]) {
      expect((await gameOverState(inbox)).gameOver).toMatchObject({
        winner: null,
        reason: GAME_OVER_REASONS.TIME_LIMIT,
        isRematchOffered: true,
      });
    }
  });

  it('ends a match with a staller who is behind TIME_LIMIT, won by the player with more hits', async () => {
    await start();
    const { p1, p2, roomId } = await startedMatch(SLOW_RULES);
    const matchEndsAt = battleOf(roomId).matchEndsAt;
    // P1 hits three cells, then only water, at once; P2 fires water one millisecond before each deadline.
    const p2Fleet = placedFleet(P2_FLEET_SEED).flatMap((ship) => ship.coordinates);
    const p1Targets = targets([...p2Fleet.slice(0, 3), ...waterOf(placedFleet(P2_FLEET_SEED))]);
    const p2Targets = targets(waterOf(placedFleet(P1_FLEET_SEED)));
    clock.advance(DICE_ANIMATION_MS);
    for (;;) {
      const battle = battleOf(roomId);
      const turnEndsAt = battle.turnTimerStartsAt + battle.turnTimeLeftMs;
      if (battle.battle.currentTurn === SEATS.P1) {
        clock.advance(1_000);
        expect(await send(p1, CLIENT_EVENTS.FIRE, { targets: [p1Targets()] })).toEqual({ ok: true });
      } else if (turnEndsAt - 1 < matchEndsAt) {
        clock.advance(turnEndsAt - 1 - clock.now());
        expect(await send(p2, CLIENT_EVENTS.FIRE, { targets: [p2Targets()] })).toEqual({ ok: true });
      } else {
        break;
      }
    }
    clock.advance(matchEndsAt - clock.now());
    for (const { inbox } of [p1, p2]) {
      expect((await gameOverState(inbox)).gameOver).toMatchObject({
        winner: SEATS.P1,
        reason: GAME_OVER_REASONS.TIME_LIMIT,
      });
    }
  });

  it(
    'ends the drop/return loop (away just under the forfeit, back, away again) TIME_LIMIT at MAX_MATCH_MS',
    async () => {
      await start();
      const started = await startedMatch(SLOW_RULES);
      const { p1, roomId, sessions } = started;
      const matchEndsAt = battleOf(roomId).matchEndsAt;
      let p2 = started.p2;
      let returns = 0;
      while (clock.now() + DISCONNECT_FORFEIT_MS - 1 < matchEndsAt) {
        await drop(p2, roomId, SEATS.P2);
        clock.advance(DISCONNECT_FORFEIT_MS - 1);
        p2 = await player(sessions.P2);
        returns++;
        expect(battleOf(roomId).isPaused).toBe(false);
      }
      // A turn never runs: every return is followed by the next drop before the clock moves.
      expect(returns).toBe(Math.floor(MAX_MATCH_MS / (DISCONNECT_FORFEIT_MS - 1)));
      await drop(p2, roomId, SEATS.P2);
      clock.advance(matchEndsAt - clock.now());
      expect((await gameOverState(p1.inbox)).gameOver).toMatchObject({
        winner: null,
        reason: GAME_OVER_REASONS.TIME_LIMIT,
      });
    },
    LONG_TEST_MS,
  );

  it('shows the same matchRemainingMs after a reload, and counts it down while the match is paused', async () => {
    await start();
    const { p1, p2, roomId, sessions } = await startedMatch(SLOW_RULES);
    const matchEndsAt = battleOf(roomId).matchEndsAt;
    clock.advance(DICE_ANIMATION_MS);
    await p1.inbox.state();
    await drop(p2, roomId, SEATS.P2);
    const paused = await p1.inbox.state();
    expect(paused.battle).toMatchObject({ isPaused: true, matchRemainingMs: matchEndsAt - clock.now() });
    clock.advance(60_000);
    const reloaded = await player(sessions.P2);
    expect((await reloaded.inbox.state()).battle).toMatchObject({
      isPaused: false,
      matchRemainingMs: MAX_MATCH_MS - DICE_ANIMATION_MS - 60_000,
    });
    expect((await p1.inbox.state()).battle?.matchRemainingMs).toBe(MAX_MATCH_MS - DICE_ANIMATION_MS - 60_000);
  });

  it('lets an honest match at the longest turns end FLEET_DESTROYED, with a rematch offered and no match timer left', async () => {
    await start();
    const { p1, p2, roomId } = await startedMatch(SLOW_RULES);
    await playToVictory(p1, p2);
    const gameOver = (await gameOverState(p1.inbox)).gameOver;
    expect(gameOver).toMatchObject({
      winner: SEATS.P1,
      reason: GAME_OVER_REASONS.FLEET_DESTROYED,
      isRematchOffered: true,
    });
    expect(rooms.matchEndsAt(roomId)).toBeUndefined();
    expect(await send(p1, CLIENT_EVENTS.REMATCH_CHOICE, { choice: REMATCH_CHOICES.SAME_RULES })).toEqual({ ok: true });
  });
});

describe('the room age (ADR-0142)', () => {
  it(
    'ends an idle rematch chain: the first game over at MAX_ROOM_AGE_MS or later offers no rematch, and the TTL closes it',
    async () => {
      await start();
      const { p1, p2, roomId } = await startedMatch(FAST_RULES);
      const endedAt = await idleRematches(p1, p2, roomId, (room) => !room.isRematchOffered);
      const last = endedAt.at(-1) ?? 0;
      const previous = endedAt.at(-2) ?? 0;
      expect(previous).toBeLessThan(CREATED_AT + MAX_ROOM_AGE_MS);
      expect(last).toBeGreaterThanOrEqual(CREATED_AT + MAX_ROOM_AGE_MS);
      for (const { inbox } of [p1, p2]) {
        expect(
          (
            await skipTo<PlayerStateSnapshot>(
              inbox,
              SERVER_EVENTS.STATE,
              (state) => state.gameOver?.isRematchOffered === false,
            )
          ).gameOver,
        ).toMatchObject({ reason: GAME_OVER_REASONS.ABANDONED, isRematchOffered: false });
      }
      for (const choice of [REMATCH_CHOICES.SAME_RULES, REMATCH_CHOICES.CHANGE_RULES]) {
        expect(await send(p1, CLIENT_EVENTS.REMATCH_CHOICE, { choice })).toEqual({
          ok: false,
          error: ERROR_CODES.NOT_ALLOWED,
        });
      }
      clock.advance(GAME_OVER_TTL_MS - 1);
      expect(rooms.get(roomId)?.phase).toBe(ROOM_PHASES.GAME_OVER);
      clock.advance(1);
      for (const { inbox } of [p1, p2]) {
        expect(await roomClosed(inbox)).toEqual({ roomId, reason: ROOM_CLOSED_REASONS.GAME_OVER_TTL });
      }
    },
    LONG_TEST_MS,
  );

  it.each([
    [
      'REMATCH_CHOICE LEAVE',
      (from: Player) => send(from, CLIENT_EVENTS.REMATCH_CHOICE, { choice: REMATCH_CHOICES.LEAVE }),
    ],
    ['LEAVE_ROOM', (from: Player) => send(from, CLIENT_EVENTS.LEAVE_ROOM, {})],
  ] as const)(
    'closes the room ROOM_AGE when a seat leaves with %s at a game over past the age, instead of waiting',
    async (_label, leave) => {
      await start();
      const { p1, p2, roomId } = await startedMatch(FAST_RULES);
      await idleRematches(p1, p2, roomId, (room) => !room.isRematchOffered);
      expect(await leave(p1)).toEqual({ ok: true });
      expect(await roomClosed(p2.inbox)).toEqual({ roomId, reason: ROOM_CLOSED_REASONS.ROOM_AGE });
      expect(rooms.get(roomId)).toBeUndefined();
      const carol = await player();
      expect(await send(carol, CLIENT_EVENTS.JOIN_ROOM, { roomId, nickname: 'Carol' })).toEqual({
        ok: false,
        error: ERROR_CODES.ROOM_NOT_FOUND,
      });
    },
    LONG_TEST_MS,
  );

  it(
    'closes a waiting room ROOM_AGE when it reaches the age, before its waiting TTL',
    async () => {
      await start();
      const { p1, p2, roomId } = await startedMatch(FAST_RULES);
      // The last game over that leaves less than the waiting TTL before the age.
      await idleRematches(p1, p2, roomId, (_room, at) => at > CREATED_AT + MAX_ROOM_AGE_MS - WAITING_TTL_MS);
      expect(rooms.get(roomId)).toMatchObject({ isRematchOffered: true });
      expect(await send(p1, CLIENT_EVENTS.LEAVE_ROOM, {})).toEqual({ ok: true });
      expect(rooms.get(roomId)?.phase).toBe(ROOM_PHASES.WAITING_FOR_OPPONENT);
      clock.advance(CREATED_AT + MAX_ROOM_AGE_MS - 1 - clock.now());
      expect(rooms.get(roomId)?.phase).toBe(ROOM_PHASES.WAITING_FOR_OPPONENT);
      clock.advance(1);
      expect(await roomClosed(p2.inbox)).toEqual({ roomId, reason: ROOM_CLOSED_REASONS.ROOM_AGE });
      expect(rooms.get(roomId)).toBeUndefined();
    },
    LONG_TEST_MS,
  );

  it(
    'ends a LEAVE/JOIN loop before the match at the age: the room closes ROOM_AGE and refuses the next join',
    async () => {
      await start();
      const { p1, p2, roomId } = await seatedPlayers();
      const negotiationMs = 9 * 60_000;
      const waitingMs = 60_000;
      let joins = 1;
      while (rooms.get(roomId) !== undefined) {
        clock.advance(negotiationMs);
        expect(await send(p2, CLIENT_EVENTS.LEAVE_ROOM, {})).toEqual({ ok: true });
        clock.advance(waitingMs);
        if (rooms.get(roomId) === undefined) {
          break;
        }
        expect(await send(p2, CLIENT_EVENTS.JOIN_ROOM, { roomId, nickname: 'Bob' })).toMatchObject({ ok: true });
        joins++;
      }
      // One join every ten minutes from the creation: the last one at 2 h 50 min, its leave at 2 h 59 min.
      expect(joins).toBe(MAX_ROOM_AGE_MS / (negotiationMs + waitingMs));
      expect(clock.now()).toBe(CREATED_AT + MAX_ROOM_AGE_MS);
      expect(await roomClosed(p1.inbox)).toEqual({ roomId, reason: ROOM_CLOSED_REASONS.ROOM_AGE });
      expect(await send(p2, CLIENT_EVENTS.JOIN_ROOM, { roomId, nickname: 'Bob' })).toEqual({
        ok: false,
        error: ERROR_CODES.ROOM_NOT_FOUND,
      });
    },
    LONG_TEST_MS,
  );

  it(
    'closes the room ROOM_AGE when a seat is forfeited past the age, without a waiting STATE first',
    async () => {
      await start();
      const { p1, p2, roomId } = await seatedPlayers();
      const leaveAndJoin = async (negotiationMs: number): Promise<void> => {
        clock.advance(negotiationMs);
        expect(await send(p2, CLIENT_EVENTS.LEAVE_ROOM, {})).toEqual({ ok: true });
        clock.advance(60_000);
        expect(await send(p2, CLIENT_EVENTS.JOIN_ROOM, { roomId, nickname: 'Bob' })).toMatchObject({ ok: true });
      };
      // Joins every ten minutes up to 2 h 50 min, then one at 2 h 58 min: a negotiation that runs past the age.
      for (let cycle = 0; cycle < 17; cycle++) {
        await leaveAndJoin(9 * 60_000);
      }
      await leaveAndJoin(7 * 60_000);
      expect(clock.now()).toBe(CREATED_AT + MAX_ROOM_AGE_MS - 2 * 60_000);

      // Bob drops at 2 h 58 min, so his seat is forfeited at 3 h 1 min, before the negotiation TTL at 3 h 8 min.
      await drop(p2, roomId, SEATS.P2);
      await skipTo<PlayerStateSnapshot>(
        p1.inbox,
        SERVER_EVENTS.STATE,
        (state) => state.opponent?.isConnected === false,
      );
      clock.advance(DISCONNECT_FORFEIT_MS - 1);
      expect(rooms.get(roomId)?.phase).toBe(ROOM_PHASES.RULES_NEGOTIATION);
      clock.advance(1);
      const seen: string[] = [];
      for (;;) {
        const message = await p1.inbox.next();
        if (message.event === SERVER_EVENTS.ROOM_CLOSED) {
          expect(message.payload).toEqual({ roomId, reason: ROOM_CLOSED_REASONS.ROOM_AGE });
          break;
        }
        seen.push(`${message.event} ${(message.payload as PlayerStateSnapshot).phase}`);
      }
      // Alice never sees the room waiting for a new opponent, which a join could have taken.
      expect(seen).toEqual([]);
      expect(rooms.get(roomId)).toBeUndefined();
    },
    LONG_TEST_MS,
  );
});
