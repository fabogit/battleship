import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import {
  CLIENT_EVENTS,
  DEFAULT_RULES,
  ERROR_CODES,
  SERVER_EVENTS,
  type CommandEvent,
  type ErrorCode,
} from '@battleship/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeGameSocket, negotiationSnapshot, provideFakeGameSocket } from '../../testing/fake-game-socket';
import { createRoomId } from '../../testing/session-fixtures';
import { TRANSPORT_ERRORS, type CommandResult, type TransportError } from './game-socket';
import { createSyncedDraft, type SyncedDraft, type SyncedDraftOptions } from './synced-draft';

const ROOM_ID = createRoomId(0);

let socket: FakeGameSocket;
let send: ReturnType<typeof vi.fn<SyncedDraftOptions<number, string>['send']>>;
let sync: SyncedDraft<number, string>;
let error: ReturnType<typeof signal<ErrorCode | TransportError | null>>;

/**
 * Makes the next update wait until the test answers it.
 * @returns Resolves the update with its reply.
 */
function holdNextReply(): (result: CommandResult<CommandEvent>) => void {
  let answer: (result: CommandResult<CommandEvent>) => void = () => undefined;
  send.mockImplementationOnce(
    (_draft, onAck) =>
      new Promise((resolve) => {
        answer = (result) => {
          onAck(result);
          resolve(result);
        };
      }),
  );
  return (result) => {
    answer(result);
  };
}

/** Lets pending acks resolve. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  socket = new FakeGameSocket();
  TestBed.configureTestingModule({ providers: [provideFakeGameSocket(socket)] });
  send = vi.fn<SyncedDraftOptions<number, string>['send']>();
  error = signal<ErrorCode | TransportError | null>(null);
  // A draft of one number, the rules version, keeps the sync itself in view.
  sync = TestBed.runInInjectionContext(() =>
    createSyncedDraft<number, string>({
      read: (snapshot) => snapshot.rulesVersion,
      empty: 0,
      equal: (a, b) => a === b,
      send,
      feedback: signal<string | null>(null),
      error,
    }),
  );
});

describe('createSyncedDraft', () => {
  describe('isUpdatePending', () => {
    it('is false before any update', () => {
      expect(sync.isUpdatePending()).toBe(false);
    });

    it('is true from sending an update until the ack of the last one in flight', async () => {
      const answerFirst = holdNextReply();
      const answerSecond = holdNextReply();

      sync.update(1);
      expect(sync.isUpdatePending()).toBe(true);
      sync.update(2);

      answerFirst({ ok: true });
      await settle();
      expect(sync.isUpdatePending()).toBe(true);

      answerSecond({ ok: true });
      await settle();
      expect(sync.isUpdatePending()).toBe(false);
      expect(error()).toBeNull();
    });

    it.each([ERROR_CODES.RATE_LIMITED, TRANSPORT_ERRORS.NOT_CONNECTED])(
      'is false again after an update fails with %s',
      async (code) => {
        const answer = holdNextReply();

        sync.update(1);
        expect(sync.isUpdatePending()).toBe(true);
        answer({ ok: false, error: code });
        await settle();

        expect(sync.isUpdatePending()).toBe(false);
        expect(error()).toBe(code);
        expect(sync.draft()).toBe(0);
      },
    );

    it('keeps STATE from replacing the draft only while it is true', async () => {
      const answer = holdNextReply();
      sync.update(1);

      socket.fire(SERVER_EVENTS.STATE, negotiationSnapshot(ROOM_ID, { rulesVersion: 5 }));
      expect(sync.draft()).toBe(1);

      answer({ ok: true });
      await settle();
      socket.fire(SERVER_EVENTS.STATE, negotiationSnapshot(ROOM_ID, { rulesVersion: 5 }));
      expect(sync.draft()).toBe(5);
    });
  });

  describe('createSyncedDraft with a STATE right behind the ack (ADR-0144)', () => {
    beforeEach(() => {
      send.mockImplementation((_draft, onAck) =>
        socket.emitWithAck(CLIENT_EVENTS.UPDATE_RULES, { rules: DEFAULT_RULES }, onAck),
      );
      socket.holdReplies();
    });

    it('replaces the draft with the STATE the last update is answered by', async () => {
      sync.update(1);

      socket.reply({ ok: true }, [SERVER_EVENTS.STATE, negotiationSnapshot(ROOM_ID, { rulesVersion: 7 })]);
      await settle();

      expect(sync.draft()).toBe(7);
      expect(sync.isUpdatePending()).toBe(false);
    });

    it('still ignores the STATE of an earlier update while a later one is in flight', async () => {
      sync.update(1);
      sync.update(2);

      socket.reply({ ok: true }, [SERVER_EVENTS.STATE, negotiationSnapshot(ROOM_ID, { rulesVersion: 1 })]);
      await settle();
      expect(sync.draft()).toBe(2);

      socket.reply({ ok: true }, [SERVER_EVENTS.STATE, negotiationSnapshot(ROOM_ID, { rulesVersion: 2 })]);
      await settle();
      expect(sync.draft()).toBe(2);
      expect(sync.isUpdatePending()).toBe(false);
    });

    it("puts back the server's draft when the update is refused, before any STATE behind the refusal", async () => {
      socket.fire(SERVER_EVENTS.STATE, negotiationSnapshot(ROOM_ID, { rulesVersion: 4 }));
      sync.update(9);

      socket.reply({ ok: false, error: ERROR_CODES.STALE_RULES });
      await settle();

      expect(sync.draft()).toBe(4);
      expect(error()).toBe(ERROR_CODES.STALE_RULES);
    });
  });
});
