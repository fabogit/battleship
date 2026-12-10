import { signal, type Provider } from '@angular/core';
import {
  DEFAULT_RULES,
  GAME_OVER_REASONS,
  MAX_MATCH_MS,
  PLACEMENT_TIME_LIMIT_MS,
  ROOM_PHASES,
  SEATS,
  otherSeat,
  type BattleSnapshot,
  type CommandEvent,
  type GameOverSnapshot,
  type PlacementSnapshot,
  type PlayerStateSnapshot,
  type Seat,
  type ServerToClientEvents,
} from '@battleship/core';
import { vi } from 'vitest';

import {
  CONNECTION_STATUSES,
  GameSocketService,
  type CloseReason,
  type CommandResult,
  type ConnectionStatus,
} from '../app/core/game-socket';
import type { MatchResult } from '../app/core/game-state';

/** A server-event listener, widened so one map can hold every event's listeners. */
type AnyListener = (payload: never) => void;

/** One server event with its payload, as `FakeGameSocket.reply` delivers it after an ack. */
export type ServerDelivery = {
  [E in keyof ServerToClientEvents]: readonly [event: E, payload: Parameters<ServerToClientEvents[E]>[0]];
}[keyof ServerToClientEvents];

/** A command `FakeGameSocket.emitWithAck` has taken and `reply` has not answered yet. */
interface PendingCommand {
  /** Ends the promise `emitWithAck` returned. */
  readonly resolve: (result: CommandResult<CommandEvent>) => void;
  /** The hook the caller passed, called with the reply before the promise resolves. */
  readonly onAck: ((result: CommandResult<CommandEvent>) => void) | undefined;
}

/**
 * Stands in for `GameSocketService` in component and service tests: `status` is a writable signal, `emitWithAck` a mock
 * the test answers with `reply` or resolves itself, and `fire` delivers a server event to the listeners registered with
 * `on`.
 */
export class FakeGameSocket {
  /** Connected by default; tests set it to see the waiting states. */
  readonly status = signal<ConnectionStatus>(CONNECTION_STATUSES.CONNECTED);
  /** `null` by default; tests set it to see the screens and status lines of a closed connection. */
  readonly closeReason = signal<CloseReason | null>(null);
  /** `null` by default; tests set it to see a retried connection. */
  readonly retryError = signal<string | null>(null);
  /** `false` by default; tests set it to see a reconnection after a drop. */
  readonly isReconnecting = signal(false);
  /** Records calls; does not change `status`. */
  readonly connect = vi.fn<() => void>();
  /** Records calls; does not change `status`. */
  readonly reconnect = vi.fn<() => void>();
  /**
   * Holds every command until `reply` answers it, in the order they were sent. `answerWith` and `holdNextReply` change
   * that for the next commands; `holdReplies` puts it back. Resolving it with `mockResolvedValue` never calls the
   * `onAck` hook, which the stores' synced drafts rely on (ADR-0144): use `answerWith` for commands of a draft.
   */
  readonly emitWithAck = vi.fn<GameSocketService['emitWithAck']>(this.holdCommand.bind(this));
  /** Commands taken by the default `emitWithAck` and not answered yet, oldest first. */
  private readonly pending: PendingCommand[] = [];
  /** Listeners by event name. */
  private readonly listeners = new Map<string, Set<AnyListener>>();

  /** Makes `emitWithAck` hold every command until `reply` answers it again, after `answerWith`. */
  holdReplies(): void {
    this.emitWithAck.mockImplementation(this.holdCommand.bind(this));
  }

  /**
   * Answers every command from now on with the same reply, one microtask after it was sent; the `onAck` hook runs first.
   * @param result The reply.
   */
  answerWith(result: CommandResult<CommandEvent>): void {
    this.emitWithAck.mockImplementation(this.answerer(result));
  }

  /**
   * Answers the next command only with this reply, like `answerWith`.
   * @param result The reply.
   */
  answerNextWith(result: CommandResult<CommandEvent>): void {
    this.emitWithAck.mockImplementationOnce(this.answerer(result));
  }

  /**
   * Holds the next command only, until the test calls the returned function with its reply.
   * @returns Answers the command: the `onAck` hook runs, then the promise resolves. Call it after the command was sent.
   */
  holdNextReply(): (result: CommandResult<CommandEvent>) => void {
    let answer: (result: CommandResult<CommandEvent>) => void = () => undefined;
    this.emitWithAck.mockImplementationOnce(
      (_event, _payload, onAck) =>
        new Promise((resolve) => {
          answer = (result) => {
            onAck?.(result);
            resolve(result);
          };
        }),
    );
    return (result) => {
      answer(result);
    };
  }

  /**
   * Builds the implementation of a command that is answered at once.
   * @param result The reply.
   * @returns An `emitWithAck` implementation.
   */
  private answerer(result: CommandResult<CommandEvent>): GameSocketService['emitWithAck'] {
    return (_event, _payload, onAck) =>
      new Promise((resolve) => {
        queueMicrotask(() => {
          onAck?.(result);
          resolve(result);
        });
      });
  }

  /**
   * Takes a command and keeps it until `reply` answers it.
   * @param _event The command, which the fake does not look at.
   * @param _payload Its payload, which the fake does not look at; the test reads it from `emitWithAck.mock.calls`.
   * @param onAck The hook the caller passed.
   * @returns Resolves with the reply.
   */
  private holdCommand(
    _event: CommandEvent,
    _payload: unknown,
    onAck?: (result: never) => void,
  ): Promise<CommandResult<CommandEvent>> {
    return new Promise((resolve) => {
      this.pending.push({ resolve, onAck: onAck as PendingCommand['onAck'] });
    });
  }

  /**
   * Answers the oldest unanswered command and then delivers server events, the way Socket.io hands over a polling
   * payload that holds an ack and the `STATE` after it: every packet is queued as its own microtask when the payload
   * is decoded, so the events run before the code awaiting the ack resumes (socket.io-client `manager.ondecoded`).
   * The `onAck` hook runs in the ack's own microtask, before the promise resolves.
   * @param result The reply to the command.
   * @param deliveries The server events that follow the ack in the same payload, in order.
   */
  reply(result: CommandResult<CommandEvent>, ...deliveries: readonly ServerDelivery[]): void {
    const command = this.pending.shift();
    if (command === undefined) {
      throw new Error('FakeGameSocket.reply: no command is waiting for its ack');
    }
    queueMicrotask(() => {
      command.onAck?.(result);
      command.resolve(result);
    });
    for (const [event, payload] of deliveries) {
      queueMicrotask(() => {
        this.fire(event, payload);
      });
    }
  }

  /**
   * Registers a listener, like `GameSocketService.on`.
   * @param event The server event.
   * @param listener Called by `fire`.
   * @returns Removes the listener.
   */
  on<E extends keyof ServerToClientEvents>(event: E, listener: ServerToClientEvents[E]): () => void {
    const listeners = this.listeners.get(event) ?? new Set<AnyListener>();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return () => listeners.delete(listener);
  }

  /**
   * Delivers a server event to its listeners, as the server would.
   * @param event The server event.
   * @param payload Its payload.
   */
  fire<E extends keyof ServerToClientEvents>(event: E, payload: Parameters<ServerToClientEvents[E]>[0]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      (listener as (payload: Parameters<ServerToClientEvents[E]>[0]) => void)(payload);
    }
  }
}

/**
 * Provides a fake in place of `GameSocketService`.
 * @param fake The fake the test drives.
 * @returns The provider.
 */
export function provideFakeGameSocket(fake: FakeGameSocket): Provider {
  return { provide: GameSocketService, useValue: fake };
}

/**
 * A snapshot of a room waiting for its second player, seen by its creator.
 * @param roomId Any well-formed id; specs use the one their route or store expects.
 * @param nickname The creator's nickname.
 * @returns A new snapshot on every call, from the creator's side (`me` is `P1`).
 */
export function waitingSnapshot(roomId: string, nickname = 'Ada'): PlayerStateSnapshot {
  return {
    roomId,
    phase: ROOM_PHASES.WAITING_FOR_OPPONENT,
    me: { seat: SEATS.P1, nickname, isConnected: true, forfeitRemainingMs: null },
    opponent: null,
    rules: DEFAULT_RULES,
    rulesVersion: 0,
    hasConfirmedRules: { me: false, opponent: false },
    placement: null,
    battle: null,
    gameOver: null,
  };
}

/**
 * A snapshot of a room in `RULES_NEGOTIATION`, seen by its creator Ada playing against Grace: by default the default
 * rules at version 0, which neither has confirmed.
 * @param roomId Any well-formed id; specs use the one their route or store expects.
 * @param negotiation The rules, their version or the confirmations to override.
 * @returns A new snapshot on every call, from the creator's side (`me` is `P1`).
 */
export function negotiationSnapshot(
  roomId: string,
  negotiation: Partial<Pick<PlayerStateSnapshot, 'rules' | 'rulesVersion' | 'hasConfirmedRules'>> = {},
): PlayerStateSnapshot {
  return {
    ...waitingSnapshot(roomId, 'Ada'),
    phase: ROOM_PHASES.RULES_NEGOTIATION,
    opponent: { seat: SEATS.P2, nickname: 'Grace', isConnected: true, forfeitRemainingMs: null },
    ...negotiation,
  };
}

/**
 * A snapshot of a room in `PLACEMENT`, seen by its creator Ada playing against Grace; both fleets start empty and
 * unconfirmed.
 * @param roomId Any well-formed id; specs use the one their route or store expects.
 * @param placement Fields of the `PLACEMENT` part to override.
 * @returns A new snapshot on every call, from the creator's side (`me` is `P1`).
 */
export function placementSnapshot(roomId: string, placement: Partial<PlacementSnapshot> = {}): PlayerStateSnapshot {
  return {
    ...waitingSnapshot(roomId, 'Ada'),
    phase: ROOM_PHASES.PLACEMENT,
    opponent: { seat: SEATS.P2, nickname: 'Grace', isConnected: true, forfeitRemainingMs: null },
    hasConfirmedRules: { me: true, opponent: true },
    placement: {
      myShips: [],
      hasConfirmed: { me: false, opponent: false },
      remainingMs: PLACEMENT_TIME_LIMIT_MS,
      startCountdownMs: null,
      ...placement,
    },
  };
}

/**
 * A snapshot of a room in `IN_PROGRESS`, seen by its creator Ada playing against Grace: no shots yet, Ada's turn, with
 * its whole time left under the default rules. Pass `turnRemainingMs: null` for the dice animation.
 * @param roomId Any well-formed id; specs use the one their route or store expects.
 * @param battle Fields of the `IN_PROGRESS` part to override.
 * @returns A new snapshot on every call, from the creator's side (`me` is `P1`).
 */
export function battleSnapshot(roomId: string, battle: Partial<BattleSnapshot> = {}): PlayerStateSnapshot {
  return {
    ...placementSnapshot(roomId),
    phase: ROOM_PHASES.IN_PROGRESS,
    placement: null,
    battle: {
      myShips: [],
      incomingShots: [],
      outgoingShots: [],
      currentTurn: SEATS.P1,
      shotsAllowed: 1,
      myDraftTargets: [],
      turnRemainingMs: DEFAULT_RULES.turnTimeLimitSeconds * 1_000,
      isPaused: false,
      afkCount: { me: 0, opponent: 0 },
      matchRemainingMs: MAX_MATCH_MS,
      ...battle,
    },
  };
}

/**
 * A snapshot of a room in `GAME_OVER`, seen by its creator Ada: by default she sank Grace's fleet, which is empty.
 * @param roomId Any well-formed id; specs use the one their route or store expects.
 * @param gameOver Fields of the `GAME_OVER` part to override.
 * @returns A new snapshot on every call, from the creator's side (`me` is `P1`).
 */
export function gameOverSnapshot(roomId: string, gameOver: Partial<GameOverSnapshot> = {}): PlayerStateSnapshot {
  return {
    ...placementSnapshot(roomId),
    phase: ROOM_PHASES.GAME_OVER,
    placement: null,
    gameOver: {
      winner: SEATS.P1,
      reason: GAME_OVER_REASONS.FLEET_DESTROYED,
      myShips: [],
      incomingShots: [],
      outgoingShots: [],
      opponentShips: [],
      rematch: { me: null, opponent: null },
      isRematchOffered: true,
      ...gameOver,
    },
  };
}

/**
 * How a match ended for the receiver, for the specs that word it: by default a win with no hits counted, as the empty
 * fleets of `gameOverSnapshot` give.
 * @param result Fields to override.
 * @returns A new result on every call.
 */
export function matchResult(result: Partial<MatchResult> = {}): MatchResult {
  return { hasWon: true, isDraw: false, myHits: 0, opponentHits: 0, ...result };
}

/** Both seats, for the specs that compare a seat with the receiver's: the creator's side alone hides a hardcoded `P1`. */
export const RECEIVER_SEATS = Object.values(SEATS);

/**
 * Seats the receiver of a snapshot: `me` takes `seat` and the opponent the other one, so a spec can play from the
 * joiner's side as well as the creator's. Only the seats move: the rest of a snapshot is already the receiver's side
 * (ADR-0038), while turns, winners and shooters name seats, which the spec picks for the seat under test.
 * @param seat The receiver's seat; `P2` for the joiner.
 * @param snapshot A snapshot from the fixtures above, seen from `P1`.
 * @returns A new snapshot, seen from `seat`.
 */
export function fromSeat(seat: Seat, snapshot: PlayerStateSnapshot): PlayerStateSnapshot {
  return {
    ...snapshot,
    me: { ...snapshot.me, seat },
    opponent: snapshot.opponent === null ? null : { ...snapshot.opponent, seat: otherSeat(seat) },
  };
}
