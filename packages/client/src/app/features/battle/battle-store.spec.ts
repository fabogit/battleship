import { TestBed } from '@angular/core/testing';
import {
  CLIENT_EVENTS,
  DEFAULT_RULES,
  ERROR_CODES,
  ORIENTATIONS,
  SEATS,
  SHIP_TYPES,
  SERVER_EVENTS,
  SHOT_OUTCOMES,
  TARGET_VIOLATIONS,
  otherSeat,
  toPlacedShip,
  type BattleSnapshot,
  type ShotResult,
} from '@battleship/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FakeGameSocket,
  RECEIVER_SEATS,
  battleSnapshot,
  fromSeat,
  gameOverSnapshot,
  provideFakeGameSocket,
} from '../../../testing/fake-game-socket';
import { TRANSPORT_ERRORS } from '../../core/game-socket';
import { GameStateService } from '../../core/game-state';
import { BATTLE_FEEDBACK, BattleStore } from './battle-store';
import { DiceAnimation } from './dice-animation';
import { createRoomId } from '../../../testing/session-fixtures';

const ROOM_ID = createRoomId(0);
const B7 = { x: 6, y: 1 };
const C3 = { x: 2, y: 2 };
const MISS_ON_J10: ShotResult = { coordinate: { x: 9, y: 9 }, outcome: SHOT_OUTCOMES.MISS };

let socket: FakeGameSocket;
let store: BattleStore;

/**
 * Delivers a battle snapshot, as the server sends it after every change.
 * @param battle Fields of the `IN_PROGRESS` part to override.
 */
function receive(battle: Partial<BattleSnapshot> = {}): void {
  socket.fire(SERVER_EVENTS.STATE, battleSnapshot(ROOM_ID, battle));
}

/**
 * Lists the payloads sent with one command.
 * @param event The command.
 * @returns Their targets, oldest first.
 */
function sent(event: typeof CLIENT_EVENTS.UPDATE_TARGETS | typeof CLIENT_EVENTS.FIRE): unknown[] {
  return socket.emitWithAck.mock.calls
    .filter(([name]) => name === event)
    .map(([, payload]) => (payload as { targets: unknown }).targets);
}

/** Lets pending acks resolve. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

/**
 * Creates the store once the room is in battle, as the view does.
 * @param battle Fields of the first snapshot's `IN_PROGRESS` part.
 */
function createStore(battle: Partial<BattleSnapshot> = {}): void {
  TestBed.inject(GameStateService);
  receive(battle);
  store = TestBed.inject(BattleStore);
}

beforeEach(() => {
  socket = new FakeGameSocket();
  socket.answerWith({ ok: true });
  TestBed.configureTestingModule({ providers: [provideFakeGameSocket(socket), BattleStore, DiceAnimation] });
});

afterEach(() => {
  TestBed.inject(GameStateService).clear();
});

// Written out on purpose (ADR-0043): renaming a key is a refactor, changing a value is not.
describe('BATTLE_FEEDBACK', () => {
  it('pins the values', () => {
    expect(Object.values(BATTLE_FEEDBACK)).toEqual(['targeted', 'untargeted', 'refused', 'fired']);
  });
});

describe('BattleStore', () => {
  describe('in salvo mode (ADR-0121)', () => {
    const SALVO = { ...DEFAULT_RULES, isSalvoModeEnabled: true };

    /**
     * Delivers a battle snapshot of a salvo match.
     * @param battle Fields of the `IN_PROGRESS` part to override.
     */
    function receiveSalvo(battle: Partial<BattleSnapshot> = {}): void {
      socket.fire(SERVER_EVENTS.STATE, { ...battleSnapshot(ROOM_ID, battle), rules: SALVO });
    }

    beforeEach(() => {
      TestBed.inject(GameStateService);
      receiveSalvo({ shotsAllowed: 5 });
      store = TestBed.inject(BattleStore);
    });

    it('counts the draft against the allowance with every tap', () => {
      expect(store.isSalvo()).toBe(true);

      store.activateCell(B7);
      expect(store.feedback()).toEqual({
        kind: BATTLE_FEEDBACK.TARGETED,
        coordinate: B7,
        count: { picked: 1, allowed: 5 },
      });
      store.activateCell(C3);
      expect(store.feedback()).toMatchObject({ count: { picked: 2, allowed: 5 } });
      store.activateCell(B7);
      expect(store.feedback()).toEqual({
        kind: BATTLE_FEEDBACK.UNTARGETED,
        coordinate: B7,
        count: { picked: 1, allowed: 5 },
      });
    });

    it("gives the next shooter's allowance from the STATE after a salvo", () => {
      const sunkShip = toPlacedShip({ type: SHIP_TYPES.DESTROYER, start: B7, orientation: ORIENTATIONS.HORIZONTAL });
      const results: ShotResult[] = [{ coordinate: B7, outcome: SHOT_OUTCOMES.SUNK, sunkShip }, MISS_ON_J10];
      socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter: SEATS.P1, results });
      receiveSalvo({ currentTurn: SEATS.P2, shotsAllowed: 4 });

      expect(store.feedback()).toMatchObject({ isMine: true, keepsTurn: false, nextShotsAllowed: 4 });
    });
  });

  it("starts from the server's draft", () => {
    createStore({ myDraftTargets: [B7] });

    expect(store.draftTargets()).toEqual([B7]);
    expect(store.canFire()).toBe(true);
  });

  describe('aiming', () => {
    beforeEach(() => {
      createStore({ outgoingShots: [MISS_ON_J10] });
    });

    it('puts a tapped cell in the draft and sends the whole draft', () => {
      store.activateCell(B7);

      expect(store.draftTargets()).toEqual([B7]);
      expect(sent(CLIENT_EVENTS.UPDATE_TARGETS)).toStrictEqual([[B7]]);
      expect(store.feedback()).toEqual({ kind: BATTLE_FEEDBACK.TARGETED, coordinate: B7, count: null });
      expect(store.canFire()).toBe(true);
    });

    it('moves the target with the next tap, and clears it with a tap on the target', () => {
      store.activateCell(B7);
      store.activateCell(C3);
      expect(store.draftTargets()).toEqual([C3]);

      store.activateCell(C3);

      expect(store.draftTargets()).toEqual([]);
      expect(sent(CLIENT_EVENTS.UPDATE_TARGETS)).toStrictEqual([[B7], [C3], []]);
      expect(store.feedback()).toEqual({ kind: BATTLE_FEEDBACK.UNTARGETED, coordinate: C3, count: null });
      expect(store.canFire()).toBe(false);
    });

    it('refuses a cell already shot without sending anything', () => {
      store.activateCell(MISS_ON_J10.coordinate);

      expect(store.draftTargets()).toEqual([]);
      expect(socket.emitWithAck).not.toHaveBeenCalled();
      expect(store.feedback()).toEqual({
        kind: BATTLE_FEEDBACK.REFUSED,
        coordinate: MISS_ON_J10.coordinate,
        reason: TARGET_VIOLATIONS.ALREADY_TARGETED,
        shotsAllowed: 1,
      });
    });

    it('keeps the local draft over a STATE sent while an update waits for its ack', async () => {
      const answer = socket.holdNextReply();
      store.activateCell(B7);

      receive({ outgoingShots: [MISS_ON_J10], myDraftTargets: [] });
      expect(store.draftTargets()).toEqual([B7]);

      answer({ ok: true });
      await settle();
      receive({ outgoingShots: [MISS_ON_J10], myDraftTargets: [C3] });
      expect(store.draftTargets()).toEqual([C3]);
    });

    it.each([TRANSPORT_ERRORS.NOT_CONNECTED, TRANSPORT_ERRORS.NO_ACK])(
      "puts back the server's draft and drops the feedback after a failed update (%s)",
      async (error) => {
        socket.answerNextWith({ ok: false, error });

        store.activateCell(B7);
        await settle();

        expect(store.draftTargets()).toEqual([]);
        expect(store.feedback()).toBeNull();
        expect(store.error()).toBe(error);
      },
    );

    it('keeps the feedback while a later update is in flight', async () => {
      const answerFirst = socket.holdNextReply();
      const answerSecond = socket.holdNextReply();
      store.activateCell(B7);
      store.activateCell(C3);

      answerFirst({ ok: false, error: TRANSPORT_ERRORS.NO_ACK });
      await settle();
      expect(store.draftTargets()).toEqual([C3]);
      expect(store.feedback()).toEqual({ kind: BATTLE_FEEDBACK.TARGETED, coordinate: C3, count: null });

      answerSecond({ ok: false, error: TRANSPORT_ERRORS.NO_ACK });
      await settle();
      expect(store.draftTargets()).toEqual([]);
      expect(store.feedback()).toBeNull();
    });

    it('keeps a refusal made while a failed update waits for its ack', async () => {
      const answer = socket.holdNextReply();
      store.activateCell(B7);
      store.activateCell(MISS_ON_J10.coordinate);

      answer({ ok: false, error: TRANSPORT_ERRORS.NO_ACK });
      await settle();

      expect(store.draftTargets()).toEqual([]);
      expect(store.error()).toBe(TRANSPORT_ERRORS.NO_ACK);
      expect(store.feedback()).toEqual({
        kind: BATTLE_FEEDBACK.REFUSED,
        coordinate: MISS_ON_J10.coordinate,
        reason: TARGET_VIOLATIONS.ALREADY_TARGETED,
        shotsAllowed: 1,
      });
    });
  });

  describe("during the opponent's turn", () => {
    beforeEach(() => {
      createStore({ currentTurn: SEATS.P2 });
    });

    it('ignores taps and has no draft', () => {
      store.activateCell(B7);

      expect(store.canTarget()).toBe(false);
      expect(store.draftTargets()).toEqual([]);
      expect(socket.emitWithAck).not.toHaveBeenCalled();
    });
  });

  describe('firing', () => {
    beforeEach(() => {
      createStore();
    });

    it('does nothing before a target is picked', async () => {
      await store.fire();

      expect(sent(CLIENT_EVENTS.FIRE)).toEqual([]);
    });

    it('fires the draft and blocks the board until the ack', async () => {
      store.activateCell(B7);
      const answer = socket.holdNextReply();

      const firing = store.fire();

      expect(sent(CLIENT_EVENTS.FIRE)).toStrictEqual([[B7]]);
      expect(store.isFiring()).toBe(true);
      expect(store.canTarget()).toBe(false);
      expect(store.canFire()).toBe(false);
      answer({ ok: true });
      await firing;
      expect(store.isFiring()).toBe(false);
      expect(store.error()).toBeNull();
    });

    it('keeps the draft and says why when the shot is refused', async () => {
      store.activateCell(B7);
      socket.answerNextWith({ ok: false, error: ERROR_CODES.NOT_YOUR_TURN });

      await store.fire();

      expect(store.error()).toBe(ERROR_CODES.NOT_YOUR_TURN);
      expect(store.draftTargets()).toEqual([B7]);
    });

    it.each(RECEIVER_SEATS)(
      'announces every fired turn, by either player, once the STATE after it arrives, as %s',
      (seat) => {
        const results = [MISS_ON_J10];
        const fired = {
          kind: BATTLE_FEEDBACK.FIRED,
          results,
          isAutomatic: false,
          keepsTurn: false,
          nextShotsAllowed: null,
        };
        socket.fire(SERVER_EVENTS.STATE, fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: seat })));
        store.activateCell(B7);
        expect(store.feedback()).toMatchObject({ kind: BATTLE_FEEDBACK.TARGETED });

        socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter: seat, results });
        expect(store.feedback()).toBeNull();
        socket.fire(SERVER_EVENTS.STATE, fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: otherSeat(seat) })));
        expect(store.feedback()).toEqual({ ...fired, isMine: true });

        socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter: otherSeat(seat), results });
        expect(store.feedback()).toBeNull();
        socket.fire(SERVER_EVENTS.STATE, fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: seat })));
        expect(store.feedback()).toEqual({ ...fired, isMine: false });
      },
    );

    it('announces the shot after a tap made between its SHOT_RESOLVED and its STATE', async () => {
      // Once FIRE's ack is in, the snapshot before the shot still shows the player's turn, so a tap is let through.
      store.activateCell(B7);
      await store.fire();
      const results = [{ coordinate: B7, outcome: SHOT_OUTCOMES.HIT }];
      socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter: SEATS.P1, results });

      store.activateCell(C3);
      expect(store.feedback()).toEqual({ kind: BATTLE_FEEDBACK.TARGETED, coordinate: C3, count: null });
      // The STATE names P1 again: the hit kept the turn, as under extra turn on hit.
      receive({ outgoingShots: results, myDraftTargets: [C3] });

      expect(store.feedback()).toEqual({
        kind: BATTLE_FEEDBACK.FIRED,
        isMine: true,
        results,
        isAutomatic: false,
        keepsTurn: true,
        nextShotsAllowed: null,
      });
    });

    it.each(RECEIVER_SEATS.flatMap((seat) => [true, false].map((isMine) => [seat, isMine] as const)))(
      'decides once whether a shot was automatic, as %s (own shot: %s): a later timeout does not relabel it',
      (seat, isMine) => {
        const shooter = isMine ? seat : otherSeat(seat);
        const counts = (shooterCount: number, otherCount: number) =>
          isMine ? { me: shooterCount, opponent: otherCount } : { me: otherCount, opponent: shooterCount };
        socket.fire(SERVER_EVENTS.STATE, fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: shooter })));

        socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter, results: [MISS_ON_J10] });
        socket.fire(
          SERVER_EVENTS.STATE,
          fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: otherSeat(shooter), afkCount: counts(0, 0) })),
        );
        expect(store.feedback()).toMatchObject({ isMine, isAutomatic: false });

        // Under "Pass the turn" both turns then time out, with no SHOT_RESOLVED: the shot still announced stays manual.
        socket.fire(
          SERVER_EVENTS.STATE,
          fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: shooter, afkCount: counts(0, 1) })),
        );
        socket.fire(
          SERVER_EVENTS.STATE,
          fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: otherSeat(shooter), afkCount: counts(1, 1) })),
        );
        expect(store.feedback()).toMatchObject({ isMine, isAutomatic: false });

        // A shot the server fires on a timeout is automatic, and stays so after the shooter's count is reset.
        socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter, results: [MISS_ON_J10] });
        socket.fire(
          SERVER_EVENTS.STATE,
          fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: otherSeat(shooter), afkCount: counts(2, 1) })),
        );
        expect(store.feedback()).toMatchObject({ isMine, isAutomatic: true });
        socket.fire(
          SERVER_EVENTS.STATE,
          fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: shooter, afkCount: counts(2, 0) })),
        );
        expect(store.feedback()).toMatchObject({ isMine, isAutomatic: true });
      },
    );

    it.each(RECEIVER_SEATS.flatMap((seat) => [true, false].map((isMine) => [seat, isMine] as const)))(
      'tells an extra turn by the shooter named again in the STATE after the shot, as %s (own shot: %s)',
      (seat, isMine) => {
        const shooter = isMine ? seat : otherSeat(seat);
        const hit = [{ coordinate: B7, outcome: SHOT_OUTCOMES.HIT }];
        socket.fire(SERVER_EVENTS.STATE, fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: shooter })));

        socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter, results: hit });
        socket.fire(SERVER_EVENTS.STATE, fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: shooter })));
        expect(store.feedback()).toMatchObject({ isMine, keepsTurn: true });

        socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter, results: [MISS_ON_J10] });
        socket.fire(SERVER_EVENTS.STATE, fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: otherSeat(shooter) })));
        expect(store.feedback()).toMatchObject({ isMine, keepsTurn: false });
      },
    );

    it('gives no extra turn and no allowance for the shot that ends the match (its STATE is GAME_OVER)', () => {
      socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter: SEATS.P1, results: [MISS_ON_J10] });
      socket.fire(SERVER_EVENTS.STATE, {
        ...gameOverSnapshot(ROOM_ID),
        rules: { ...DEFAULT_RULES, isSalvoModeEnabled: true },
      });

      expect(store.feedback()).toMatchObject({ isAutomatic: false, keepsTurn: false, nextShotsAllowed: null });
    });

    it.each(RECEIVER_SEATS)(
      'keeps isAutomatic per shot across two STATEs from the same seat under extra turn on hit, as %s (#33)',
      (seat) => {
        // The shooter's time runs out twice in a row, and both automatic shots hit: the turn stays, the count goes on.
        const hit = (coordinate: { x: number; y: number }) => [{ coordinate, outcome: SHOT_OUTCOMES.HIT }];
        const shooterTurn = (shooterCount: number) =>
          fromSeat(seat, battleSnapshot(ROOM_ID, { currentTurn: seat, afkCount: { me: shooterCount, opponent: 0 } }));
        socket.fire(SERVER_EVENTS.STATE, shooterTurn(0));

        socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter: seat, results: hit(B7) });
        socket.fire(SERVER_EVENTS.STATE, shooterTurn(1));
        expect(store.feedback()).toMatchObject({ isMine: true, isAutomatic: true, keepsTurn: true });

        socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter: seat, results: hit(C3) });
        socket.fire(SERVER_EVENTS.STATE, shooterTurn(2));
        expect(store.feedback()).toMatchObject({ isMine: true, isAutomatic: true, keepsTurn: true });

        // Then the player fires a hit by hand: their count is reset, so the shot is not automatic, and the turn stays.
        socket.fire(SERVER_EVENTS.SHOT_RESOLVED, { shooter: seat, results: hit({ x: 0, y: 0 }) });
        socket.fire(SERVER_EVENTS.STATE, shooterTurn(0));
        expect(store.feedback()).toMatchObject({ isMine: true, isAutomatic: false, keepsTurn: true });
      },
    );

    it('drops the draft when the turn passes', () => {
      store.activateCell(B7);

      receive({ currentTurn: SEATS.P2, outgoingShots: [{ coordinate: B7, outcome: SHOT_OUTCOMES.MISS }] });

      expect(store.draftTargets()).toEqual([]);
    });
  });

  describe('BattleStore with packets right behind an ack (ADR-0144)', () => {
    beforeEach(() => {
      socket.holdReplies();
      createStore();
    });

    it('replaces the draft with the STATE that answers the last UPDATE_TARGETS', async () => {
      store.activateCell(B7);

      socket.reply({ ok: true }, [SERVER_EVENTS.STATE, battleSnapshot(ROOM_ID, { myDraftTargets: [C3] })]);
      await settle();

      expect(store.draftTargets()).toEqual([C3]);
    });

    it("words the shot from the STATE that follows FIRE's ack and its SHOT_RESOLVED in one payload", async () => {
      store.activateCell(B7);
      socket.reply({ ok: true });
      await settle();
      const firing = store.fire();

      socket.reply(
        { ok: true },
        [SERVER_EVENTS.SHOT_RESOLVED, { shooter: SEATS.P1, results: [MISS_ON_J10] }],
        [
          SERVER_EVENTS.STATE,
          battleSnapshot(ROOM_ID, {
            currentTurn: SEATS.P2,
            outgoingShots: [{ coordinate: B7, outcome: SHOT_OUTCOMES.MISS }],
          }),
        ],
      );
      await firing;

      expect(store.feedback()).toEqual({
        kind: BATTLE_FEEDBACK.FIRED,
        isMine: true,
        results: [MISS_ON_J10],
        isAutomatic: false,
        keepsTurn: false,
        nextShotsAllowed: null,
      });
      expect(store.isFiring()).toBe(false);
    });
  });
});
