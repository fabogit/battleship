import { DestroyRef, Service, computed, inject, signal, type Signal } from '@angular/core';
import {
  GAME_OVER_REASONS,
  ROOM_PHASES,
  countHits,
  SERVER_EVENTS,
  type Coordinate,
  type DiceRolledPayload,
  type GameOverReason,
  type PlacedShip,
  type PlayerStateSnapshot,
  type RoomPhase,
  type ShotResult,
} from '@battleship/core';

import { GameSocketService } from './game-socket';

/**
 * How often running countdowns are recomputed, in ms (ADR-0036): a displayed second is at most this late. Ticks run
 * only while a countdown is running.
 */
export const COUNTDOWN_TICK_MS = 250;

/** One board as the receiver sees it, for the board component. */
export interface BoardView {
  /** Ships drawn on the board: the receiver's own fleet, or the opponent's ships the receiver may see. */
  readonly ships: readonly PlacedShip[];
  /** Shots fired at this board, oldest first. */
  readonly shots: readonly ShotResult[];
}

/** The opponent's board as the receiver knows it (fog-of-war). */
export interface TrackingBoardView extends BoardView {
  /** The receiver's draft targets for the current turn; empty when it is not their turn. */
  readonly draftTargets: readonly Coordinate[];
}

/** The dice roll that started the match, as this client received it (ADR-0107). */
export interface ReceivedDiceRoll extends DiceRolledPayload {
  /** `performance.now()` when `DICE_ROLLED` arrived, in ms: the animation plays `DICE_ANIMATION_MS` from there. */
  readonly receivedAt: number;
}

/** How a match ended for the receiver, in the numbers the game-over words need (ADR-0141). */
export interface MatchResult {
  /** Whether the receiver won; `false` for a match without a winner (`ABANDONED`, a `TIME_LIMIT` draw). */
  readonly hasWon: boolean;
  /** Whether the match was a draw: it reached `MAX_MATCH_MS` with as many hits on each fleet. */
  readonly isDraw: boolean;
  /** The receiver's hits on the opponent's fleet, from the shots of the game-over snapshot. */
  readonly myHits: number;
  /** The opponent's hits on the receiver's fleet, from the shots of the game-over snapshot. */
  readonly opponentHits: number;
}

/**
 * The result of the match a player left at game over, as the one left behind saw it (ADR-0126). The client keeps it from
 * the room's last game-over snapshot; the server sends nothing of the match once a seat is freed, so a reload loses it.
 */
export interface DepartedMatch extends MatchResult {
  /** How the match ended. */
  readonly reason: GameOverReason;
}

/** A snapshot with the moment it arrived, which every countdown counts from, and what changed for the opponent. */
interface SyncedSnapshot {
  /** The latest `STATE`. */
  readonly snapshot: PlayerStateSnapshot;
  /** `performance.now()` when it arrived, in ms. */
  readonly receivedAt: number;
  /** The opponent's nickname when this snapshot brought them back from a disconnection, else `null`. */
  readonly returnedNickname: string | null;
  /** The nickname of a player whose seat was freed, before the match or at game over, while it stays free; else `null`. */
  readonly departedNickname: string | null;
  /** The match the departed player left at game over, while their seat stays free; `null` for a seat freed before it. */
  readonly departedMatch: DepartedMatch | null;
}

/** Where a countdown reads its remaining time in a snapshot. */
interface CountdownSource {
  /**
   * Reads the remaining time.
   * @param snapshot The snapshot it was sent in.
   * @returns Remaining ms when the server sent the snapshot, or `null` when this countdown does not apply.
   */
  readonly remainingMs: (snapshot: PlayerStateSnapshot) => number | null;
  /**
   * Tells whether the server holds this countdown still.
   * @param snapshot The snapshot it was sent in.
   * @returns Whether the remaining time stays as sent.
   */
  readonly isFrozen: (snapshot: PlayerStateSnapshot) => boolean;
}

/** The current turn; frozen while the match is paused (docs/server.md#disconnection--pause-in_progress). */
const TURN: CountdownSource = {
  remainingMs: (snapshot) => snapshot.battle?.turnRemainingMs ?? null,
  isFrozen: (snapshot) => snapshot.battle?.isPaused === true,
};

/** The placement deadline; never frozen, unlike the turn. */
const PLACEMENT: CountdownSource = {
  remainingMs: (snapshot) => snapshot.placement?.remainingMs ?? null,
  isFrozen: () => false,
};

/** The start countdown, while both fleets are confirmed. */
const START: CountdownSource = {
  remainingMs: (snapshot) => snapshot.placement?.startCountdownMs ?? null,
  isFrozen: () => false,
};

/** The opponent's forfeit clock while they are disconnected; it runs regardless of pause. */
const OPPONENT_FORFEIT: CountdownSource = {
  remainingMs: (snapshot) => snapshot.opponent?.forfeitRemainingMs ?? null,
  isFrozen: () => false,
};

/** The match's time limit, `MAX_MATCH_MS` from its start (ADR-0141); runs regardless of pause, unlike the turn. */
const MATCH: CountdownSource = {
  remainingMs: (snapshot) => snapshot.battle?.matchRemainingMs ?? null,
  isFrozen: () => false,
};

/** Every countdown, to find the longest one still running after a snapshot. */
const COUNTDOWNS: readonly CountdownSource[] = [TURN, PLACEMENT, START, OPPONENT_FORFEIT, MATCH];

/**
 * Holds the latest `STATE` snapshot, the client's single source of truth, and derives what the views need from it
 * (docs/client.md#reactive-model). Timers come as remaining ms; local countdowns tick from there and re-sync on every
 * snapshot (ADR-0036).
 */
@Service()
export class GameStateService {
  /** The latest snapshot with its arrival time; written only by `apply` and `clear`. */
  private readonly synced = signal<SyncedSnapshot | null>(null);
  /** `performance.now()` at the latest tick or snapshot, in ms; what the countdowns are computed against. */
  private readonly now = signal(0);
  /** The interval refreshing `now`; set only while a countdown is running. */
  private ticker: ReturnType<typeof setInterval> | undefined;

  /** Set by `DICE_ROLLED`, cleared by a snapshot of another room or outside `IN_PROGRESS`; read through `diceRoll`. */
  private readonly diceRollSignal = signal<ReceivedDiceRoll | null>(null);

  /**
   * The dice roll that started the match in progress, when this client received it live (ADR-0107); `null` otherwise,
   * after a reload in particular: the snapshot carries no dice, only who starts (ADR-0106).
   */
  readonly diceRoll = this.diceRollSignal.asReadonly();

  /** The latest snapshot; `null` before the first `STATE` and after `clear()`. */
  readonly snapshot = computed(() => this.synced()?.snapshot ?? null);

  /** The room's phase; `null` without a snapshot. */
  readonly phase = computed<RoomPhase | null>(() => this.snapshot()?.phase ?? null);

  /** Whether the current turn is the receiver's, dice animation and pause included. */
  readonly isMyTurn = computed(() => {
    const snapshot = this.snapshot();
    return snapshot?.battle ? snapshot.battle.currentTurn === snapshot.me.seat : false;
  });

  /**
   * The receiver's board: their ships, and in battle and at game over the opponent's shots on them, all read from the
   * snapshot (ADR-0064); `null` in the other phases.
   */
  readonly myFleet = computed<BoardView | null>(() => {
    const snapshot = this.snapshot();
    if (snapshot?.placement) {
      return { ships: snapshot.placement.myShips, shots: [] };
    }
    if (snapshot?.battle) {
      return { ships: snapshot.battle.myShips, shots: snapshot.battle.incomingShots };
    }
    if (snapshot?.gameOver) {
      return { ships: snapshot.gameOver.myShips, shots: snapshot.gameOver.incomingShots };
    }
    return null;
  });

  /**
   * The opponent's board: in battle the receiver's shots, the ships they sank and their draft; at game over the
   * revealed fleet under the receiver's shots, from the snapshot (ADR-0064). `null` in the other phases.
   */
  readonly trackingBoard = computed<TrackingBoardView | null>(() => {
    const snapshot = this.snapshot();
    if (snapshot?.battle) {
      const shots = snapshot.battle.outgoingShots;
      return {
        ships: shots.flatMap((shot) => (shot.sunkShip ? [shot.sunkShip] : [])),
        shots,
        draftTargets: snapshot.battle.myDraftTargets,
      };
    }
    if (snapshot?.gameOver) {
      const { opponentShips, outgoingShots } = snapshot.gameOver;
      return { ships: opponentShips, shots: outgoingShots, draftTargets: [] };
    }
    return null;
  });

  /**
   * The shots fired in the match in progress, by both players: the first shot ends the dice animation (ADR-0106), and
   * every shot is a step of the turn, an extra turn on a hit included. `0` outside `IN_PROGRESS`, at game over too.
   */
  readonly shotCount = computed(() => {
    const battle = this.snapshot()?.battle;
    return battle ? battle.incomingShots.length + battle.outgoingShots.length : 0;
  });

  /** Whether `SET_PAUSED { isPaused: true }` would be accepted: a running match with the opponent disconnected. */
  readonly canPause = computed(() => this.isOpponentAway() && this.snapshot()?.battle?.isPaused === false);

  /** Whether `SET_PAUSED { isPaused: false }` would be accepted: a paused match with the opponent disconnected. */
  readonly canResume = computed(() => this.isOpponentAway() && this.snapshot()?.battle?.isPaused === true);

  /**
   * The opponent who came back in the latest snapshot: their nickname until the next snapshot, else `null`
   * (ADR-0077).
   */
  readonly opponentReturned = computed(() => this.synced()?.returnedNickname ?? null);

  /**
   * The player whose seat was freed while this client followed the room, before the match or at game over (ADR-0073,
   * ADR-0077, ADR-0123): their nickname until someone takes the seat or another room's snapshot arrives, else `null`.
   */
  readonly opponentDeparted = computed(() => this.synced()?.departedNickname ?? null);

  /**
   * The result of the match the departed player left at game over (ADR-0126), while their seat stays free; `null` for a
   * seat freed before the match, and when this client did not keep the game-over snapshot: after a reload, or in a tab
   * that entered the room after the match.
   */
  readonly departedMatch = computed(() => this.synced()?.departedMatch ?? null);

  /** Whether the receiver won; `null` until game over, `false` for a match without a winner (`ABANDONED`, a draw). */
  readonly hasWon = computed(() => {
    const snapshot = this.snapshot();
    return snapshot?.gameOver ? snapshot.gameOver.winner === snapshot.me.seat : null;
  });

  /** How the match ended for the receiver, with both players' hits (ADR-0141); `null` until game over. */
  readonly matchResult = computed(() => {
    const snapshot = this.snapshot();
    return snapshot === null ? null : toMatchResult(snapshot);
  });

  /**
   * Time left before the match ends with `TIME_LIMIT`, in ms (ADR-0141); `null` outside battle. Never frozen: it keeps
   * going down while the match is paused.
   */
  readonly matchRemainingMs = this.countdown(MATCH);

  /** Time left in the current turn, in ms; frozen while paused, `null` outside battle and during the dice animation. */
  readonly turnRemainingMs = this.countdown(TURN);

  /** Time left before unconfirmed fleets are completed and locked, in ms; `null` outside placement. */
  readonly placementRemainingMs = this.countdown(PLACEMENT);

  /** Time left before the match starts, in ms; `null` unless both fleets are confirmed. */
  readonly startCountdownMs = this.countdown(START);

  /** Time left before the disconnected opponent forfeits their seat, in ms; `null` while they are connected. */
  readonly opponentForfeitRemainingMs = this.countdown(OPPONENT_FORFEIT);

  /**
   * Applies every `STATE` from the socket and keeps every `DICE_ROLLED` with its arrival time; stops listening and
   * ticking with the injector.
   */
  constructor() {
    const socket = inject(GameSocketService);
    const stopListeningToState = socket.on(SERVER_EVENTS.STATE, (snapshot) => {
      this.apply(snapshot);
    });
    // Sent right before the `STATE` that starts the match (ADR-0094), while the room page still shows placement.
    const stopListeningToDice = socket.on(SERVER_EVENTS.DICE_ROLLED, (payload) => {
      this.diceRollSignal.set({ ...payload, receivedAt: performance.now() });
    });
    inject(DestroyRef).onDestroy(() => {
      stopListeningToState();
      stopListeningToDice();
      this.stopTicking();
    });
  }

  /**
   * Forgets the snapshot and the dice roll and stops the countdowns, e.g. after leaving the room; the next `STATE`
   * starts over.
   */
  clear(): void {
    this.stopTicking();
    this.synced.set(null);
    this.diceRollSignal.set(null);
  }

  /**
   * Stores a snapshot, compares the opponent with the previous snapshot of the same room, and re-syncs every countdown
   * to its remaining times. Ticks every `COUNTDOWN_TICK_MS` until the longest running countdown reaches zero. Drops the
   * dice roll once the snapshot is of another room or outside `IN_PROGRESS`: it belonged to a match that is over.
   * @param snapshot The `STATE` just received.
   */
  private apply(snapshot: PlayerStateSnapshot): void {
    const receivedAt = performance.now();
    const previous = this.synced();
    const before = previous?.snapshot.roomId === snapshot.roomId ? previous : null;
    if (snapshot.phase !== ROOM_PHASES.IN_PROGRESS || (previous !== null && before === null)) {
      this.diceRollSignal.set(null);
    }
    const opponent = snapshot.opponent;
    const wasAway = before?.snapshot.opponent?.isConnected === false;
    const hasDeparted = opponent === null && before !== null;
    this.stopTicking();
    this.now.set(receivedAt);
    this.synced.set({
      snapshot,
      receivedAt,
      returnedNickname: wasAway && opponent?.isConnected === true ? opponent.nickname : null,
      departedNickname: hasDeparted ? (before.snapshot.opponent?.nickname ?? before.departedNickname) : null,
      departedMatch: hasDeparted ? (toDepartedMatch(before.snapshot) ?? before.departedMatch) : null,
    });

    const longestMs = Math.max(
      0,
      ...COUNTDOWNS.filter((source) => !source.isFrozen(snapshot)).map((source) => source.remainingMs(snapshot) ?? 0),
    );
    if (longestMs > 0) {
      this.ticker = setInterval(() => {
        const now = performance.now();
        this.now.set(now);
        if (now - receivedAt >= longestMs) {
          this.stopTicking();
        }
      }, COUNTDOWN_TICK_MS);
    }
  }

  /** Clears the tick interval, if any. */
  private stopTicking(): void {
    clearInterval(this.ticker);
    this.ticker = undefined;
  }

  /**
   * Builds a countdown signal: the remaining time sent in the snapshot minus the time elapsed since it arrived, never
   * below zero; held still while the source is frozen.
   * @param source Where the remaining time is read.
   * @returns Remaining ms, or `null` when the countdown does not apply.
   */
  private countdown(source: CountdownSource): Signal<number | null> {
    return computed(() => {
      const synced = this.synced();
      const remainingMs = synced === null ? null : source.remainingMs(synced.snapshot);
      if (synced === null || remainingMs === null) {
        return null;
      }
      if (source.isFrozen(synced.snapshot)) {
        return remainingMs;
      }
      return Math.max(0, remainingMs - (this.now() - synced.receivedAt));
    });
  }

  /**
   * Tells whether the opponent is seated but disconnected during a match, when `SET_PAUSED` is allowed.
   * @returns Whether the receiver may pause or resume.
   */
  private isOpponentAway(): boolean {
    const snapshot = this.snapshot();
    return snapshot?.battle ? snapshot.opponent?.isConnected === false : false;
  }
}

/**
 * How a game-over snapshot says the match ended (ADR-0141).
 * @param snapshot A snapshot of the receiver.
 * @returns Whether the receiver won or the match was drawn, and both players' hits; `null` outside `GAME_OVER`.
 */
function toMatchResult(snapshot: PlayerStateSnapshot): MatchResult | null {
  const { gameOver } = snapshot;
  if (gameOver === null) {
    return null;
  }
  return {
    hasWon: gameOver.winner === snapshot.me.seat,
    isDraw: gameOver.winner === null && gameOver.reason === GAME_OVER_REASONS.TIME_LIMIT,
    myHits: countHits({ ships: gameOver.opponentShips, shots: gameOver.outgoingShots }),
    opponentHits: countHits({ ships: gameOver.myShips, shots: gameOver.incomingShots }),
  };
}

/**
 * The result a game-over snapshot shows, for the player left behind once the other leaves (ADR-0126).
 * @param snapshot The snapshot before the seat was freed.
 * @returns The result and why the match ended, or `null` outside `GAME_OVER`.
 */
function toDepartedMatch(snapshot: PlayerStateSnapshot): DepartedMatch | null {
  const result = toMatchResult(snapshot);
  return result === null || snapshot.gameOver === null ? null : { ...result, reason: snapshot.gameOver.reason };
}
