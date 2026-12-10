import { TestBed } from '@angular/core/testing';
import {
  DEFAULT_RULES,
  DISCONNECT_FORFEIT_MS,
  GAME_OVER_REASONS,
  ORIENTATIONS,
  PLACEMENT_TIME_LIMIT_MS,
  ROOM_PHASES,
  SEATS,
  SERVER_EVENTS,
  SHIP_TYPES,
  SHOT_OUTCOMES,
  START_COUNTDOWN_MS,
  otherSeat,
  toPlacedShip,
  type BattleSnapshot,
  type DiceRolledPayload,
  type GameOverSnapshot,
  type PlacementSnapshot,
  type PlayerStateSnapshot,
  type PlayerView,
  type ShotResult,
} from '@battleship/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RECEIVER_SEATS, fromSeat } from '../../testing/fake-game-socket';
import { GameSocketService } from './game-socket';
import { COUNTDOWN_TICK_MS, GameStateService } from './game-state';
import { createRoomId } from '../../testing/session-fixtures';

const ME: PlayerView = { seat: SEATS.P1, nickname: 'Ada', isConnected: true, forfeitRemainingMs: null };
const OPPONENT: PlayerView = { seat: SEATS.P2, nickname: 'Grace', isConnected: true, forfeitRemainingMs: null };
const OPPONENT_AWAY: PlayerView = { ...OPPONENT, isConnected: false, forfeitRemainingMs: DISCONNECT_FORFEIT_MS };

const MY_SHIPS = [
  toPlacedShip({ type: SHIP_TYPES.DESTROYER, start: { x: 0, y: 0 }, orientation: ORIENTATIONS.HORIZONTAL }),
  toPlacedShip({ type: SHIP_TYPES.CARRIER, start: { x: 0, y: 2 }, orientation: ORIENTATIONS.VERTICAL }),
];
const SUNK_DESTROYER = toPlacedShip({
  type: SHIP_TYPES.DESTROYER,
  start: { x: 5, y: 5 },
  orientation: ORIENTATIONS.VERTICAL,
});
const OUTGOING: readonly ShotResult[] = [
  { coordinate: { x: 9, y: 9 }, outcome: SHOT_OUTCOMES.MISS },
  { coordinate: { x: 5, y: 5 }, outcome: SHOT_OUTCOMES.HIT },
  { coordinate: { x: 5, y: 6 }, outcome: SHOT_OUTCOMES.SUNK, sunkShip: SUNK_DESTROYER },
];
const INCOMING: readonly ShotResult[] = [{ coordinate: { x: 0, y: 0 }, outcome: SHOT_OUTCOMES.HIT }];

function waiting(): PlayerStateSnapshot {
  return {
    roomId: createRoomId(0),
    phase: ROOM_PHASES.WAITING_FOR_OPPONENT,
    me: ME,
    opponent: null,
    rules: DEFAULT_RULES,
    rulesVersion: 0,
    hasConfirmedRules: { me: false, opponent: false },
    placement: null,
    battle: null,
    gameOver: null,
  };
}

function placement(overrides: Partial<PlacementSnapshot> = {}): PlayerStateSnapshot {
  return {
    ...waiting(),
    phase: ROOM_PHASES.PLACEMENT,
    opponent: OPPONENT,
    hasConfirmedRules: { me: true, opponent: true },
    placement: {
      myShips: MY_SHIPS,
      hasConfirmed: { me: false, opponent: false },
      remainingMs: PLACEMENT_TIME_LIMIT_MS,
      startCountdownMs: null,
      ...overrides,
    },
  };
}

function battle(overrides: Partial<BattleSnapshot> = {}, opponent: PlayerView = OPPONENT): PlayerStateSnapshot {
  return {
    ...waiting(),
    phase: ROOM_PHASES.IN_PROGRESS,
    opponent,
    hasConfirmedRules: { me: true, opponent: true },
    battle: {
      myShips: MY_SHIPS,
      incomingShots: INCOMING,
      outgoingShots: OUTGOING,
      currentTurn: SEATS.P1,
      shotsAllowed: 1,
      myDraftTargets: [{ x: 3, y: 3 }],
      turnRemainingMs: 30_000,
      isPaused: false,
      afkCount: { me: 0, opponent: 0 },
      matchRemainingMs: 5_400_000,
      ...overrides,
    },
  };
}

function gameOver(overrides: Partial<GameOverSnapshot> = {}): PlayerStateSnapshot {
  return {
    ...waiting(),
    phase: ROOM_PHASES.GAME_OVER,
    opponent: OPPONENT,
    hasConfirmedRules: { me: true, opponent: true },
    gameOver: {
      winner: SEATS.P1,
      reason: GAME_OVER_REASONS.FLEET_DESTROYED,
      myShips: MY_SHIPS,
      incomingShots: INCOMING,
      outgoingShots: OUTGOING,
      opponentShips: [SUNK_DESTROYER],
      rematch: { me: null, opponent: null },
      isRematchOffered: true,
      ...overrides,
    },
  };
}

let receiveState: ((snapshot: PlayerStateSnapshot) => void) | undefined;
let receiveDice: ((payload: DiceRolledPayload) => void) | undefined;
let socket: { readonly on: ReturnType<typeof vi.fn> };
let state: GameStateService;

/** Delivers a `STATE` as the server would. */
function receive(snapshot: PlayerStateSnapshot): void {
  if (receiveState === undefined) {
    throw new Error('GameStateService is not listening to STATE');
  }
  receiveState(snapshot);
}

beforeEach(() => {
  vi.useFakeTimers();
  receiveState = undefined;
  receiveDice = undefined;
  socket = {
    on: vi.fn((event: string, listener: (payload: unknown) => void) => {
      if (event === SERVER_EVENTS.STATE) {
        receiveState = listener;
        return () => {
          receiveState = undefined;
        };
      }
      if (event === SERVER_EVENTS.DICE_ROLLED) {
        receiveDice = listener;
        return () => {
          receiveDice = undefined;
        };
      }
      return () => undefined;
    }),
  };
  TestBed.configureTestingModule({ providers: [{ provide: GameSocketService, useValue: socket }] });
  state = TestBed.inject(GameStateService);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GameStateService', () => {
  describe('views', () => {
    it('has nothing to show before the first snapshot', () => {
      expect(state.snapshot()).toBeNull();
      expect(state.phase()).toBeNull();
      expect(state.isMyTurn()).toBe(false);
      expect(state.myFleet()).toBeNull();
      expect(state.trackingBoard()).toBeNull();
      expect(state.canPause()).toBe(false);
      expect(state.canResume()).toBe(false);
      expect(state.hasWon()).toBeNull();
    });

    it('stores every snapshot the server sends', () => {
      const snapshot = waiting();

      receive(snapshot);

      expect(state.snapshot()).toBe(snapshot);
      expect(state.phase()).toBe(ROOM_PHASES.WAITING_FOR_OPPONENT);
      expect(state.myFleet()).toBeNull();
      expect(state.trackingBoard()).toBeNull();
    });

    it('shows the draft fleet without shots during placement', () => {
      receive(placement());

      expect(state.myFleet()).toEqual({ ships: MY_SHIPS, shots: [] });
      expect(state.trackingBoard()).toBeNull();
      expect(state.isMyTurn()).toBe(false);
    });

    it('shows both boards in battle, with only the sunk ships of the opponent', () => {
      receive(battle());

      expect(state.myFleet()).toEqual({ ships: MY_SHIPS, shots: INCOMING });
      expect(state.trackingBoard()).toEqual({
        ships: [SUNK_DESTROYER],
        shots: OUTGOING,
        draftTargets: [{ x: 3, y: 3 }],
      });
    });

    it.each(RECEIVER_SEATS)('tells whose turn it is, as %s', (seat) => {
      receive(fromSeat(seat, battle({ currentTurn: seat })));
      expect(state.isMyTurn()).toBe(true);

      receive(fromSeat(seat, battle({ currentTurn: otherSeat(seat), myDraftTargets: [] })));
      expect(state.isMyTurn()).toBe(false);
    });

    it('counts the shots of the match in progress, by both players', () => {
      expect(state.shotCount()).toBe(0);

      receive(placement());
      expect(state.shotCount()).toBe(0);

      receive(battle({ incomingShots: [], outgoingShots: [] }));
      expect(state.shotCount()).toBe(0);

      receive(battle({ outgoingShots: [] }));
      expect(state.shotCount()).toBe(INCOMING.length);

      receive(battle());
      expect(state.shotCount()).toBe(INCOMING.length + OUTGOING.length);

      receive(gameOver());
      expect(state.shotCount()).toBe(0);
    });

    it('allows pausing and resuming only while the opponent is disconnected', () => {
      receive(battle());
      expect([state.canPause(), state.canResume()]).toEqual([false, false]);

      receive(battle({ isPaused: false }, OPPONENT_AWAY));
      expect([state.canPause(), state.canResume()]).toEqual([true, false]);

      receive(battle({ isPaused: true }, OPPONENT_AWAY));
      expect([state.canPause(), state.canResume()]).toEqual([false, true]);

      receive({ ...placement(), opponent: OPPONENT_AWAY });
      expect([state.canPause(), state.canResume()]).toEqual([false, false]);
    });

    it.each(RECEIVER_SEATS)('reads both final boards from the game-over snapshot, as %s', (seat) => {
      // A reload at game over: no battle snapshot was seen in this tab (#52, F16).
      receive(fromSeat(seat, gameOver({ winner: otherSeat(seat) })));

      expect(state.myFleet()).toEqual({ ships: MY_SHIPS, shots: INCOMING });
      expect(state.trackingBoard()).toEqual({ ships: [SUNK_DESTROYER], shots: OUTGOING, draftTargets: [] });
    });

    it('draws the game-over boards from the snapshot, not from the battle seen before it', () => {
      const finalShot: ShotResult = { coordinate: { x: 4, y: 4 }, outcome: SHOT_OUTCOMES.MISS };
      receive(battle({ incomingShots: [], outgoingShots: [] }));

      receive(gameOver({ incomingShots: [...INCOMING, finalShot] }));

      expect(state.myFleet()).toEqual({ ships: MY_SHIPS, shots: [...INCOMING, finalShot] });
      expect(state.trackingBoard()?.shots).toEqual(OUTGOING);
    });

    it('listens to STATE and DICE_ROLLED only: every board comes from the snapshot (ADR-0064)', () => {
      expect(socket.on.mock.calls.map(([event]) => event as string)).toEqual([
        SERVER_EVENTS.STATE,
        SERVER_EVENTS.DICE_ROLLED,
      ]);
    });

    it.each(RECEIVER_SEATS)('tells whether the receiver won, as %s', (seat) => {
      receive(fromSeat(seat, gameOver({ winner: seat })));
      expect(state.hasWon()).toBe(true);

      receive(fromSeat(seat, gameOver({ winner: otherSeat(seat), reason: GAME_OVER_REASONS.SURRENDER })));
      expect(state.hasWon()).toBe(false);

      receive(fromSeat(seat, gameOver({ winner: null, reason: GAME_OVER_REASONS.ABANDONED })));
      expect(state.hasWon()).toBe(false);
    });

    it.each(RECEIVER_SEATS)(
      "counts both players' hits and tells a draw from an abandoned match, as %s (#133)",
      (seat) => {
        // `gameOver()` holds 2 shots of the receiver on the opponent's destroyer and 1 of the opponent's on the receiver's.
        receive(fromSeat(seat, gameOver({ winner: seat, reason: GAME_OVER_REASONS.TIME_LIMIT })));
        expect(state.matchResult()).toEqual({ hasWon: true, isDraw: false, myHits: 2, opponentHits: 1 });

        receive(fromSeat(seat, gameOver({ winner: otherSeat(seat), reason: GAME_OVER_REASONS.TIME_LIMIT })));
        expect(state.matchResult()).toMatchObject({ hasWon: false, isDraw: false });

        receive(fromSeat(seat, gameOver({ winner: null, reason: GAME_OVER_REASONS.TIME_LIMIT })));
        expect(state.matchResult()).toMatchObject({ hasWon: false, isDraw: true });

        receive(fromSeat(seat, gameOver({ winner: null, reason: GAME_OVER_REASONS.ABANDONED })));
        expect(state.matchResult()).toMatchObject({ hasWon: false, isDraw: false });

        receive(fromSeat(seat, battle()));
        expect(state.matchResult()).toBeNull();
      },
    );

    it('forgets the snapshot on clear()', () => {
      receive(battle());

      state.clear();

      expect(state.snapshot()).toBeNull();
      expect(state.turnRemainingMs()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('opponent changes (#25)', () => {
    it('reports a return for one snapshot, even when nothing read the drop in between', () => {
      receive(placement());
      receive({ ...placement(), opponent: OPPONENT_AWAY });
      receive(placement());

      expect(state.opponentReturned()).toBe('Grace');

      receive(placement({ remainingMs: 1_000 }));
      expect(state.opponentReturned()).toBeNull();
    });

    it('does not report a return across rooms or from the first snapshot', () => {
      receive({ ...placement(), opponent: OPPONENT_AWAY });
      receive({ ...placement(), roomId: createRoomId(1) });

      expect(state.opponentReturned()).toBeNull();
    });

    it('remembers who left while the seat stays free, until someone takes it (ADR-0073)', () => {
      receive({ ...placement(), opponent: OPPONENT_AWAY });
      receive(waiting());
      receive(waiting());

      expect(state.opponentDeparted()).toBe('Grace');

      receive({ ...placement(), opponent: { ...OPPONENT, nickname: 'Linus' } });
      expect(state.opponentDeparted()).toBeNull();
    });

    it('reports nobody leaving a room that never had an opponent, or another room', () => {
      receive(waiting());
      expect(state.opponentDeparted()).toBeNull();

      receive(placement());
      receive({ ...waiting(), roomId: createRoomId(1) });
      expect(state.opponentDeparted()).toBeNull();
    });

    it('forgets both on clear()', () => {
      receive(placement());
      receive(waiting());

      state.clear();

      expect(state.opponentDeparted()).toBeNull();
      expect(state.opponentReturned()).toBeNull();
    });
  });

  describe('a player who left at game over (#36, ADR-0126)', () => {
    it.each([
      ['won', SEATS.P1, GAME_OVER_REASONS.SURRENDER, true, false],
      ['lost', SEATS.P2, GAME_OVER_REASONS.FLEET_DESTROYED, false, false],
      ['abandoned', null, GAME_OVER_REASONS.ABANDONED, false, false],
      ['drew', null, GAME_OVER_REASONS.TIME_LIMIT, false, true],
    ] as const)(
      'keeps the result of a match the receiver %s, with who left',
      (_case, winner, reason, hasWon, isDraw) => {
        receive(gameOver({ winner, reason }));
        receive(waiting());

        expect(state.opponentDeparted()).toBe('Grace');
        expect(state.departedMatch()).toEqual({ hasWon, isDraw, myHits: 2, opponentHits: 1, reason });
      },
    );

    it('keeps it while the seat stays free, and drops it once someone takes the seat', () => {
      receive(gameOver());
      receive(waiting());
      receive({ ...waiting(), me: { ...ME, isConnected: true } });

      expect(state.departedMatch()).toEqual({
        hasWon: true,
        isDraw: false,
        myHits: 2,
        opponentHits: 1,
        reason: GAME_OVER_REASONS.FLEET_DESTROYED,
      });

      receive({ ...placement(), opponent: { ...OPPONENT, nickname: 'Linus' } });
      expect(state.departedMatch()).toBeNull();
      // A joiner who leaves before the match leaves no result behind.
      receive(waiting());
      expect(state.opponentDeparted()).toBe('Linus');
      expect(state.departedMatch()).toBeNull();
    });

    it('keeps no result for a seat freed before the match', () => {
      receive(placement());
      receive(waiting());

      expect(state.opponentDeparted()).toBe('Grace');
      expect(state.departedMatch()).toBeNull();
    });

    it('keeps the result for a socket that reconnects into the waiting room after missing the leave', () => {
      // The snapshot stays across a reconnection, so the next one is compared with it: only the other player's leave
      // takes a room from GAME_OVER to WAITING_FOR_OPPONENT with this seat kept.
      receive(gameOver({ winner: SEATS.P2, reason: GAME_OVER_REASONS.DISCONNECT_FORFEIT }));
      receive({ ...waiting(), me: { ...ME } });

      expect(state.departedMatch()).toEqual({
        hasWon: false,
        isDraw: false,
        myHits: 2,
        opponentHits: 1,
        reason: GAME_OVER_REASONS.DISCONNECT_FORFEIT,
      });
    });

    it('keeps none after a reload, or from another room', () => {
      receive(waiting());
      expect(state.departedMatch()).toBeNull();

      receive(gameOver());
      receive({ ...waiting(), roomId: createRoomId(1) });
      expect(state.departedMatch()).toBeNull();
      expect(state.opponentDeparted()).toBeNull();
    });

    it('forgets it on clear()', () => {
      receive(gameOver());
      receive(waiting());

      state.clear();

      expect(state.departedMatch()).toBeNull();
    });
  });

  describe('countdowns', () => {
    it('counts the turn down locally from the remaining time in the snapshot', () => {
      receive(battle({ turnRemainingMs: 30_000 }));
      expect(state.turnRemainingMs()).toBe(30_000);

      vi.advanceTimersByTime(1_000);
      expect(state.turnRemainingMs()).toBe(29_000);

      vi.advanceTimersByTime(COUNTDOWN_TICK_MS);
      expect(state.turnRemainingMs()).toBe(28_750);
    });

    it('re-syncs to every snapshot instead of trusting the local count', () => {
      receive(battle({ turnRemainingMs: 30_000 }));
      vi.advanceTimersByTime(3_000);
      expect(state.turnRemainingMs()).toBe(27_000);

      // The server's clock ran faster: its next snapshot wins.
      receive(battle({ turnRemainingMs: 25_000 }));
      expect(state.turnRemainingMs()).toBe(25_000);

      vi.advanceTimersByTime(1_000);
      expect(state.turnRemainingMs()).toBe(24_000);
    });

    it('stops at zero and stops ticking', () => {
      receive(battle({ turnRemainingMs: 1_000, matchRemainingMs: 1_000 }));

      vi.advanceTimersByTime(5_000);

      expect(state.turnRemainingMs()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('holds the turn still while paused, but not the forfeit clock', () => {
      receive(battle({ turnRemainingMs: 12_000, isPaused: true }, OPPONENT_AWAY));

      vi.advanceTimersByTime(10_000);

      expect(state.turnRemainingMs()).toBe(12_000);
      expect(state.opponentForfeitRemainingMs()).toBe(DISCONNECT_FORFEIT_MS - 10_000);
    });

    it('keeps counting the match down while paused, and ticks for it after the turn is held still (#133)', () => {
      receive(battle({ turnRemainingMs: 12_000, matchRemainingMs: 600_000, isPaused: true }, OPPONENT_AWAY));
      expect(state.matchRemainingMs()).toBe(600_000);

      vi.advanceTimersByTime(10_000);

      expect(state.turnRemainingMs()).toBe(12_000);
      expect(state.matchRemainingMs()).toBe(590_000);
    });

    it('counts the match down beside the turn, re-syncs to every snapshot, and has none outside battle (#133)', () => {
      receive(battle({ turnRemainingMs: 30_000, matchRemainingMs: 90_000 }));
      vi.advanceTimersByTime(30_000);
      expect(state.matchRemainingMs()).toBe(60_000);

      receive(battle({ matchRemainingMs: 45_000 }));
      expect(state.matchRemainingMs()).toBe(45_000);

      vi.advanceTimersByTime(50_000);
      expect(state.matchRemainingMs()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      receive(gameOver());
      expect(state.matchRemainingMs()).toBeNull();
    });

    it('has no turn countdown during the dice animation', () => {
      receive(battle({ turnRemainingMs: null, matchRemainingMs: 0 }));

      expect(state.turnRemainingMs()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('runs the placement deadline and the start countdown side by side', () => {
      receive(placement({ remainingMs: 20_000, startCountdownMs: START_COUNTDOWN_MS }));

      vi.advanceTimersByTime(2_000);

      expect(state.placementRemainingMs()).toBe(18_000);
      expect(state.startCountdownMs()).toBe(START_COUNTDOWN_MS - 2_000);
      expect(state.turnRemainingMs()).toBeNull();
    });

    it('drops countdowns that the next snapshot no longer carries', () => {
      receive(placement({ startCountdownMs: START_COUNTDOWN_MS }));

      // The opponent unlocked their fleet: the start countdown is cancelled.
      receive(placement({ startCountdownMs: null }));

      expect(state.startCountdownMs()).toBeNull();
      expect(state.placementRemainingMs()).toBe(PLACEMENT_TIME_LIMIT_MS);
    });

    it('does not tick when no countdown is running', () => {
      receive(waiting());

      expect(state.opponentForfeitRemainingMs()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('dice roll (ADR-0107)', () => {
    const ROLL: DiceRolledPayload = {
      rolls: [
        { P1: 3, P2: 3 },
        { P1: 6, P2: 1 },
      ],
      starter: SEATS.P1,
    };

    /** Delivers `DICE_ROLLED` as the server would, right before the `STATE` that starts the match. */
    function roll(): void {
      receiveDice?.(ROLL);
    }

    it('keeps the roll with the time it arrived, for the match it starts', () => {
      receive(placement({ startCountdownMs: 100 }));
      vi.advanceTimersByTime(100);
      const arrivedAt = performance.now();

      roll();
      receive(battle({ turnRemainingMs: null, incomingShots: [], outgoingShots: [] }));
      vi.advanceTimersByTime(5_000);
      receive(battle({ turnRemainingMs: 30_000 }));

      expect(state.diceRoll()).toEqual({ ...ROLL, receivedAt: arrivedAt });
    });

    it('drops it once the match is over, in another room, and on clear()', () => {
      roll();
      receive(battle());
      receive(gameOver());
      expect(state.diceRoll()).toBeNull();

      roll();
      receive(battle());
      receive({ ...battle(), roomId: createRoomId(1) });
      expect(state.diceRoll()).toBeNull();

      roll();
      state.clear();
      expect(state.diceRoll()).toBeNull();
    });
  });

  it('stops listening and ticking when the injector is destroyed', () => {
    receive(battle());

    TestBed.resetTestingModule();

    expect(receiveState).toBeUndefined();
    expect(receiveDice).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
