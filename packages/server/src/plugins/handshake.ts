// Socket.io handshake checks and session binding (docs/server.md#sessions--reconnection): the protocol version, then the
// stored session, in a namespace middleware (ADR-0061); a valid session gets its seat back, latest connection wins.

import {
  ERROR_CODES,
  parseSessionCredentials,
  PROTOCOL_VERSION,
  SERVER_EVENTS,
  type ErrorCode,
  type SessionCredentials,
} from '@battleship/core';
import fp from 'fastify-plugin';

import type { FastifyBaseLogger } from 'fastify';

import type { RoomManager } from '../room/room-manager.js';
import type { GameServer, GameSocket, SeatBinding } from './socket-io.js';

/**
 * Query parameter that carries the protocol version for tools that cannot send the handshake `auth`, such as Postman
 * (ADR-0062). Read only when `auth` has no `protocolVersion`; a session is never read from the query.
 */
export const PROTOCOL_VERSION_QUERY_PARAM = 'protocolVersion';

/** What the `handshake` plugin needs; `createServer` passes the same registry as to `room-handlers`. */
export interface HandshakeOptions {
  /** The open rooms, where a session's seat is looked up. */
  readonly rooms: RoomManager;
}

/** The handshake as the middleware reads it: Socket.io's own, typed loosely since every field is client input. */
type Handshake = Pick<GameSocket['handshake'], 'auth' | 'query'>;

/** What the handshake check decided: refused with an error code, or accepted with the seat a session reopens. */
export type HandshakeVerdict =
  | {
      /** Discriminant: the connection is refused. */
      readonly ok: false;
      /** `PROTOCOL_MISMATCH` or `SESSION_INVALID`; it becomes the `connect_error` message (ADR-0061). */
      readonly error: ErrorCode;
    }
  | {
      /** Discriminant: the connection goes ahead. */
      readonly ok: true;
      /** The seat a valid session reopens; absent when the handshake carries no session. */
      readonly binding?: SeatBinding;
    };

/**
 * Checks the handshake of every socket before it connects (ADR-0061): a wrong or missing protocol version is refused
 * with `PROTOCOL_MISMATCH`, then a malformed, unknown or expired session with `SESSION_INVALID`; the refusal reaches
 * the client as a `connect_error` whose message is the code, and Socket.io does not retry it. A socket with a valid
 * session is bound to its seat; when it connects, its seat is looked up again, since the room may have closed or the
 * seat been freed since the middleware, and a seat it lost ends the connection, whose retry gets `SESSION_INVALID`
 * (ADR-0140). Otherwise it joins the room's Socket.io room, then any socket that held the seat gets
 * `SESSION_REPLACED` and is disconnected (ADR-0063). Registered before `room-handlers`, whose `connection` listener
 * runs after this one: it records the seat as connected again and sends the `STATE` (ADR-0072). A check that throws
 * refuses the connection with `SERVER_ERROR` (ADR-0104).
 */
export default fp<HandshakeOptions>(
  (app, options, done) => {
    const { rooms } = options;

    app.io.use((socket, next) => {
      let verdict: HandshakeVerdict;
      try {
        verdict = checkHandshake(socket.handshake, rooms);
      } catch (error) {
        // Socket.io runs middlewares inside a promise nobody awaits, so a throw would end the process (ADR-0104). The
        // check has changed nothing yet: only this connection is refused.
        app.log.error({ socketId: socket.id, err: error }, 'Handshake failed');
        next(new Error(ERROR_CODES.SERVER_ERROR));
        return;
      }
      if (!verdict.ok) {
        app.log.info({ socketId: socket.id, error: verdict.error }, 'Handshake refused');
        next(new Error(verdict.error));
        return;
      }
      if (verdict.binding !== undefined) {
        socket.data.binding = verdict.binding;
      }
      next();
    });

    app.io.on('connection', (socket) => {
      const binding = socket.data.binding;
      if (binding === undefined) {
        return;
      }
      const log = app.log.child({ socketId: socket.id });
      // Socket.io connects the socket one `process.nextTick` after the middlewares (`Namespace._add`), and whatever ran
      // in between may have closed the room or freed the seat: the session is looked up again (ADR-0140).
      if (!isSeatStillHeld(socket, binding, rooms, log)) {
        delete socket.data.binding;
        log.info({ roomId: binding.roomId, seat: binding.seat }, 'Session lost before connection');
        // The connection, not the namespace: Socket.io reconnects, and the middleware refuses the session it sends
        // again with `SESSION_INVALID`, which the client handles as after a server restart (ADR-0070).
        socket.conn.close();
        return;
      }
      // Joined before the old sockets go: when a replaced socket disconnects, the seat still has this one, so the
      // replacement never counts as the seat dropping (ADR-0072).
      void socket.join(binding.roomId);
      replacePreviousSockets(app.io, socket, binding, log);
      log.info({ roomId: binding.roomId, seat: binding.seat }, 'Session resumed');
    });

    done();
  },
  { name: 'handshake', fastify: '5.x', dependencies: ['socket-io'] },
);

/**
 * Decides whether a handshake may connect, and to which seat (docs/protocol.md#handshake). The version is checked
 * before the session, so an outdated client is told to reload even when its stored session is gone too.
 * @param handshake The socket's handshake: `auth` from the client's `auth` option, `query` from the URL.
 * @param rooms The open rooms, where a session's secret is looked up.
 * @returns The refusal, or the seat a valid session reopens.
 */
export function checkHandshake(handshake: Handshake, rooms: RoomManager): HandshakeVerdict {
  const auth: Readonly<Record<string, unknown>> = handshake.auth;
  if (!hasProtocolVersion(handshake)) {
    return { ok: false, error: ERROR_CODES.PROTOCOL_MISMATCH };
  }
  if (!Object.hasOwn(auth, 'session')) {
    return { ok: true };
  }
  const credentials: SessionCredentials | null = parseSessionCredentials(auth['session']);
  const found = credentials === null ? undefined : rooms.findSeat(credentials);
  if (found === undefined) {
    return { ok: false, error: ERROR_CODES.SESSION_INVALID };
  }
  return { ok: true, binding: { roomId: found.state.roomId, seat: found.seat } };
}

/**
 * Whether the handshake speaks this server's protocol: `auth.protocolVersion` strictly equal to `PROTOCOL_VERSION`
 * when `auth` has one, otherwise a single `protocolVersion` query parameter equal to its decimal form (ADR-0062).
 * @param handshake The socket's handshake.
 * @returns `false` for a missing, different or ill-typed version.
 */
function hasProtocolVersion(handshake: Handshake): boolean {
  const auth: Readonly<Record<string, unknown>> = handshake.auth;
  if (Object.hasOwn(auth, 'protocolVersion')) {
    return auth['protocolVersion'] === PROTOCOL_VERSION;
  }
  return handshake.query[PROTOCOL_VERSION_QUERY_PARAM] === String(PROTOCOL_VERSION);
}

/**
 * Whether the session a socket was bound to in the middleware still holds its seat when the socket connects
 * (ADR-0140): the room is open, and the same seat holds the handshake's secret.
 * @param socket The socket connecting, with the handshake the middleware read.
 * @param binding The seat the middleware bound it to.
 * @param rooms The open rooms.
 * @param log The socket's logger, for a lookup that throws.
 * @returns `false` when the seat went, or when the lookup threw: a `connection` listener that throws ends the process
 * (ADR-0104), so the socket is treated as having lost its seat, and the retry's handshake runs the lookup again.
 */
function isSeatStillHeld(
  socket: GameSocket,
  binding: SeatBinding,
  rooms: RoomManager,
  log: FastifyBaseLogger,
): boolean {
  try {
    const verdict = checkHandshake(socket.handshake, rooms);
    return verdict.ok && verdict.binding?.roomId === binding.roomId && verdict.binding.seat === binding.seat;
  } catch (error) {
    log.error({ err: error }, 'Handshake failed');
    return false;
  }
}

/**
 * Latest connection wins (ADR-0014): every other socket bound to the same seat gets `SESSION_REPLACED`, then a
 * namespace disconnect, which reaches the client after the event on any transport and stops its reconnection
 * (ADR-0063).
 * @param io The server, to find the room's sockets.
 * @param socket The socket taking the seat.
 * @param binding The seat it takes.
 * @param log The new socket's logger.
 */
function replacePreviousSockets(
  io: GameServer,
  socket: GameSocket,
  binding: SeatBinding,
  log: FastifyBaseLogger,
): void {
  // Copied first: each disconnect removes its socket from the set being walked.
  for (const socketId of [...(io.sockets.adapter.rooms.get(binding.roomId) ?? [])]) {
    const peer = io.sockets.sockets.get(socketId);
    const peerBinding = peer?.data.binding;
    if (
      peer === undefined ||
      peer.id === socket.id ||
      peerBinding?.roomId !== binding.roomId ||
      peerBinding.seat !== binding.seat
    ) {
      continue;
    }
    log.info({ roomId: binding.roomId, seat: binding.seat, replacedSocketId: peer.id }, 'Session replaced');
    peer.emit(SERVER_EVENTS.SESSION_REPLACED, {});
    peer.disconnect();
  }
}
