import {
  CLIENT_EVENTS,
  DICE_ANIMATION_MS,
  DISCONNECT_FORFEIT_MS,
  ERROR_CODES,
  GAME_OVER_REASONS,
  MAX_MATCH_MS,
  MAX_ROOM_AGE_MS,
  REMATCH_CHOICES,
  ROOM_PHASES,
  SEATS,
  SHOT_OUTCOMES,
  type Seat,
  type ShotResult,
} from '@battleship/core';
import { describe, expect, it } from 'vitest';

import { disconnectSeat, forfeitSeat, leaveRoom, reconnectSeat } from '../../src/room/presence.js';
import { chooseRematch } from '../../src/room/rematch.js';
import { RoomManager } from '../../src/room/room-manager.js';
import {
  applyCommand,
  endMatch,
  timeOutMatch,
  type BattleRoom,
  type GameOverRoom,
  type SeatCommand,
} from '../../src/room/room.js';
import { projectSnapshot } from '../../src/room/snapshot.js';
import { battleRoom, cellsOf, deepFreeze, negotiationRoom, NOW, P2_SECRET, waitingRoom } from './fixtures.js';

// The match time limit (ADR-0141) and the room age bound (ADR-0142), as pure transitions.

/**
 * A battle where each seat has hit the first cells of the other's fleet, and fired nothing else.
 * @param hits How many cells each seat hit.
 * @returns The room in battle, with `matchEndsAt` as `battleRoom()` set it.
 */
function battleWithHits(hits: Readonly<Record<Seat, number>>): BattleRoom {
  const state = battleRoom();
  const shotsAt = (board: Seat, count: number): ShotResult[] =>
    cellsOf(state.battle.boards[board].ships)
      .slice(0, count)
      .map((coordinate) => ({ coordinate, outcome: SHOT_OUTCOMES.HIT }));
  return {
    ...state,
    battle: {
      ...state.battle,
      boards: {
        P1: { ...state.battle.boards.P1, shots: shotsAt(SEATS.P1, hits.P2) },
        P2: { ...state.battle.boards.P2, shots: shotsAt(SEATS.P2, hits.P1) },
      },
    },
  };
}

/**
 * Ends a match by surrender at a given time.
 * @param at When it ends, in epoch ms.
 * @returns The room in `GAME_OVER`.
 */
function endedAt(at: number): GameOverRoom {
  const state = battleRoom();
  return endMatch(state, state.battle, SEATS.P1, GAME_OVER_REASONS.SURRENDER, at);
}

describe('timeOutMatch (ADR-0141)', () => {
  it('sets the end of a match MAX_MATCH_MS after its entry into IN_PROGRESS, before the dice animation', () => {
    const state = battleRoom();
    expect(state.matchEndsAt).toBe(state.turnTimerStartsAt - DICE_ANIMATION_MS + MAX_MATCH_MS);
  });

  it('does nothing before matchEndsAt', () => {
    const state = battleRoom();
    expect(timeOutMatch(state, state.matchEndsAt - 1)).toBeNull();
  });

  it.each([
    { hits: { P1: 5, P2: 3 }, winner: SEATS.P1 },
    { hits: { P1: 2, P2: 9 }, winner: SEATS.P2 },
    { hits: { P1: 4, P2: 4 }, winner: null },
    { hits: { P1: 0, P2: 0 }, winner: null },
  ])('ends the match TIME_LIMIT at matchEndsAt: hits $hits.P1 to $hits.P2 → winner $winner', ({ hits, winner }) => {
    const state = deepFreeze(battleWithHits(hits));
    const ended = timeOutMatch(state, state.matchEndsAt);
    expect(ended).toMatchObject({
      phase: ROOM_PHASES.GAME_OVER,
      reason: GAME_OVER_REASONS.TIME_LIMIT,
      winner,
      battle: state.battle,
      rematch: { P1: null, P2: null },
      isRematchOffered: true,
    });
  });

  it('counts hit cells, not shots: misses do not count', () => {
    const state = battleWithHits({ P1: 2, P2: 3 });
    const misses: ShotResult[] = [
      { coordinate: { x: 9, y: 9 }, outcome: SHOT_OUTCOMES.MISS },
      { coordinate: { x: 8, y: 9 }, outcome: SHOT_OUTCOMES.MISS },
    ];
    const withMisses: BattleRoom = {
      ...state,
      battle: {
        ...state.battle,
        boards: {
          ...state.battle.boards,
          P2: { ...state.battle.boards.P2, shots: [...state.battle.boards.P2.shots, ...misses] },
        },
      },
    };
    const cellsHitByP1 = withMisses.battle.boards.P2.shots.filter((shot) =>
      cellsOf(withMisses.battle.boards.P2.ships).some(
        (cell) => cell.x === shot.coordinate.x && cell.y === shot.coordinate.y,
      ),
    );
    // The fixture's fleets leave (9, 9) and (8, 9) as water.
    expect(cellsHitByP1).toHaveLength(2);
    expect(timeOutMatch(withMisses, withMisses.matchEndsAt)?.winner).toBe(SEATS.P2);
  });

  it('ends the match while it is paused too, with a seat away: the match clock does not stop', () => {
    const away = disconnectSeat(battleWithHits({ P1: 1, P2: 0 }), SEATS.P2, NOW);
    expect(away).toMatchObject({ isPaused: true });
    expect(timeOutMatch(away as BattleRoom, (away as BattleRoom).matchEndsAt)).toMatchObject({
      reason: GAME_OVER_REASONS.TIME_LIMIT,
      winner: SEATS.P1,
    });
  });
});

describe('commands at the end of the match (ADR-0141)', () => {
  /**
   * Every battle command from the seat on its turn, as it would be sent at the last moment.
   * @param state The room in battle.
   * @returns The commands, by event name.
   */
  function battleCommands(state: BattleRoom): readonly SeatCommand[] {
    const seat = state.battle.currentTurn;
    const targets = [{ x: 9, y: 9 }];
    return [
      { type: CLIENT_EVENTS.FIRE, seat, payload: { targets } },
      { type: CLIENT_EVENTS.UPDATE_TARGETS, seat, payload: { targets } },
      { type: CLIENT_EVENTS.SET_PAUSED, seat, payload: { isPaused: true } },
      { type: CLIENT_EVENTS.SURRENDER, seat, payload: {} },
    ];
  }

  it('accepts every battle command one millisecond before matchEndsAt', () => {
    // The other seat away, so SET_PAUSED is allowed too (ADR-0074).
    const fresh = battleRoom();
    const other = fresh.battle.currentTurn === SEATS.P1 ? SEATS.P2 : SEATS.P1;
    const state = disconnectSeat(fresh, other, NOW) as BattleRoom;
    for (const command of battleCommands(state)) {
      expect(applyCommand(state, command, state.matchEndsAt - 1).ok, command.type).toBe(true);
    }
  });

  it('refuses every battle command WRONG_PHASE from matchEndsAt on, before the MATCH timer has run', () => {
    const state = deepFreeze(battleWithHits({ P1: 2, P2: 2 }));
    for (const command of battleCommands(state)) {
      expect(applyCommand(state, command, state.matchEndsAt), command.type).toEqual({
        ok: false,
        error: ERROR_CODES.WRONG_PHASE,
      });
    }
    // A late shot cannot turn the draw into a win: the timer still finds equal hits.
    expect(timeOutMatch(state, state.matchEndsAt + 5)?.winner).toBeNull();
  });
});

describe('matchRemainingMs in the snapshot (ADR-0141)', () => {
  it('counts down to zero, through a pause, while the turn time stays frozen', () => {
    const state = battleRoom();
    const start = state.matchEndsAt - MAX_MATCH_MS;
    expect(projectSnapshot(state, SEATS.P1, start).battle?.matchRemainingMs).toBe(MAX_MATCH_MS);
    const paused = disconnectSeat(state, SEATS.P2, start + 60_000);
    const frozenTurn = projectSnapshot(paused, SEATS.P1, start + 60_000).battle?.turnRemainingMs;
    const later = projectSnapshot(paused, SEATS.P1, start + 120_000).battle;
    expect(later?.turnRemainingMs).toBe(frozenTurn);
    expect(later?.matchRemainingMs).toBe(MAX_MATCH_MS - 120_000);
    expect(projectSnapshot(paused, SEATS.P2, state.matchEndsAt + 5_000).battle?.matchRemainingMs).toBe(0);
  });
});

describe('the room age (ADR-0142)', () => {
  it('stamps createdAt at creation and carries it through join, match, game over, rematch and leave', () => {
    const state = battleRoom();
    expect(waitingRoom().createdAt).toBe(NOW);
    expect(negotiationRoom().createdAt).toBe(NOW);
    expect(state.createdAt).toBe(NOW);
    const over = endedAt(NOW + 60_000);
    expect(over.createdAt).toBe(NOW);
    const chosen = chooseRematch(over, SEATS.P1, REMATCH_CHOICES.SAME_RULES, NOW + 61_000);
    const both = chosen.ok ? chooseRematch(chosen.state, SEATS.P2, REMATCH_CHOICES.SAME_RULES, NOW + 62_000) : chosen;
    expect(both).toMatchObject({ ok: true, state: { phase: ROOM_PHASES.PLACEMENT, createdAt: NOW } });
    expect(leaveRoom(over, SEATS.P2, NOW + 63_000)).toMatchObject({
      state: { phase: ROOM_PHASES.WAITING_FOR_OPPONENT, createdAt: NOW },
    });
  });

  it('offers a rematch after a match that ends before MAX_ROOM_AGE_MS, and none after one that ends at it or later', () => {
    expect(endedAt(NOW + MAX_ROOM_AGE_MS - 1).isRematchOffered).toBe(true);
    expect(endedAt(NOW + MAX_ROOM_AGE_MS).isRematchOffered).toBe(false);
    const state = battleRoom();
    expect(timeOutMatch(state, NOW + MAX_ROOM_AGE_MS)?.isRematchOffered).toBe(false);
  });

  it.each([REMATCH_CHOICES.SAME_RULES, REMATCH_CHOICES.CHANGE_RULES])(
    'refuses %s with NOT_ALLOWED in a room that offers no rematch, and leaves the room as it was',
    (choice) => {
      const over = deepFreeze(endedAt(NOW + MAX_ROOM_AGE_MS));
      expect(chooseRematch(over, SEATS.P1, choice, NOW + MAX_ROOM_AGE_MS + 1)).toEqual({
        ok: false,
        error: ERROR_CODES.NOT_ALLOWED,
      });
    },
  );

  it.each([
    { label: 'past the age', ageLeftMs: 0, isRematchOffered: false },
    { label: 'one millisecond before it', ageLeftMs: 1, isRematchOffered: true },
  ])(
    'decides the offer when a SURRENDER or a disconnect forfeit ends the match $label',
    ({ ageLeftMs, isRematchOffered }) => {
      const fresh = battleRoom();
      const startedAt = fresh.matchEndsAt - MAX_MATCH_MS;
      const endsAt = startedAt + DISCONNECT_FORFEIT_MS;
      // A room created so that the match ends `ageLeftMs` before its age.
      const state: BattleRoom = { ...fresh, createdAt: endsAt + ageLeftMs - MAX_ROOM_AGE_MS };
      expect(applyCommand(state, { type: CLIENT_EVENTS.SURRENDER, seat: SEATS.P2, payload: {} }, endsAt)).toMatchObject(
        {
          ok: true,
          state: { phase: ROOM_PHASES.GAME_OVER, reason: GAME_OVER_REASONS.SURRENDER, isRematchOffered },
        },
      );
      expect(forfeitSeat(disconnectSeat(state, SEATS.P2, startedAt), SEATS.P2, endsAt)).toMatchObject({
        phase: ROOM_PHASES.GAME_OVER,
        reason: GAME_OVER_REASONS.DISCONNECT_FORFEIT,
        isRematchOffered,
      });
    },
  );

  it('refuses a JOIN_ROOM into a waiting room at the age ROOM_NOT_FOUND, its ROOM_AGE timer not run yet', () => {
    const state = deepFreeze(waitingRoom());
    const join = {
      type: CLIENT_EVENTS.JOIN_ROOM,
      payload: { roomId: state.roomId, nickname: 'Bob' },
      playerSecret: P2_SECRET,
    } as const;
    expect(applyCommand(state, join, NOW + MAX_ROOM_AGE_MS - 1)).toMatchObject({
      ok: true,
      state: { phase: ROOM_PHASES.RULES_NEGOTIATION },
    });
    expect(applyCommand(state, join, NOW + MAX_ROOM_AGE_MS)).toEqual({ ok: false, error: ERROR_CODES.ROOM_NOT_FOUND });
  });

  it('still accepts LEAVE in a room that offers no rematch', () => {
    const over = endedAt(NOW + MAX_ROOM_AGE_MS);
    expect(chooseRematch(over, SEATS.P1, REMATCH_CHOICES.LEAVE, NOW + MAX_ROOM_AGE_MS + 1)).toMatchObject({
      ok: true,
      hasLeft: true,
      state: { phase: ROOM_PHASES.WAITING_FOR_OPPONENT },
    });
  });

  it('shows isRematchOffered to both seats in the game-over snapshot', () => {
    for (const [at, isOffered] of [
      [NOW + MAX_ROOM_AGE_MS - 1, true],
      [NOW + MAX_ROOM_AGE_MS, false],
    ] as const) {
      for (const seat of Object.values(SEATS)) {
        expect(projectSnapshot(endedAt(at), seat, at).gameOver?.isRematchOffered).toBe(isOffered);
      }
    }
  });

  it('keeps the decision for the whole game over: a return after the age does not withdraw an offered rematch', () => {
    const away = disconnectSeat(endedAt(NOW + MAX_ROOM_AGE_MS - 1), SEATS.P2, NOW + MAX_ROOM_AGE_MS - 1);
    const back = reconnectSeat(away, SEATS.P2, NOW + MAX_ROOM_AGE_MS + DISCONNECT_FORFEIT_MS);
    expect(back).toMatchObject({ phase: ROOM_PHASES.GAME_OVER, isRematchOffered: true });
  });
});

describe('RoomManager.ageClosesAt (ADR-0142)', () => {
  it('is createdAt + MAX_ROOM_AGE_MS for a waiting room, and undefined in any other phase or for no room', () => {
    const rooms = new RoomManager();
    const created = rooms.createRoom({ nickname: 'Alice' }, NOW);
    if (!created.ok) {
      expect.fail('the room was not created');
    }
    expect(rooms.ageClosesAt(created.roomId)).toBe(NOW + MAX_ROOM_AGE_MS);
    rooms.joinRoom({ roomId: created.roomId, nickname: 'Bob' }, NOW);
    expect(rooms.get(created.roomId)?.phase).toBe(ROOM_PHASES.RULES_NEGOTIATION);
    expect(rooms.ageClosesAt(created.roomId)).toBeUndefined();
    expect(rooms.ageClosesAt('unknown')).toBeUndefined();
  });
});
