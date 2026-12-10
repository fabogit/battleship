---
status: accepted
date: 2026-12-09
---

# ADR-0144: State that the `STATE` after an ack reads is recorded from the ack's own delivery

`GameSocketService.emitWithAck` takes an optional third argument, `onAck`. It is called once with the same result the promise resolves with, inside the ack's delivery and before the promise resolves. A store that decides something from the `STATE` right after its command records what that decision needs in `onAck`, not after `await`. `createSyncedDraft` passes the hook to its stores' `send`, and settles an update from it: the update count drops, the error is set and a refused update is rolled back, all before the next packet. `RulesStore` records the version an accepted `UPDATE_RULES` got in the same call. Details in [Client: Socket service](../client.md#socket-service) and [Client: Rules screen](../client.md#rules-screen) (#140).

## The cause

Socket.io-client delivers every decoded packet in its own microtask: `Manager.ondecoded` calls `nextTick`, which is `Promise.resolve().then` (socket.io-client 4.8.4, `manager.js`). On the polling transport `decodePayload(data).forEach` decodes every packet of an HTTP response at once (engine.io-client 6.6.7, `transports/polling.js`), and the server puts the ack and the `STATE` after it in one response whenever the connection has no poll pending when it writes: the client has just been answered and has not polled again yet ([ADR-0047](0047-reply-order.md) sends them back to back). The microtasks are then queued in packet order: the ack's, which resolves the promise, then the `STATE`'s, and only then the continuation of the code that awaited the promise. The `STATE` listeners run before it.

Three decisions of the client read that order wrong:

- the rules notice credits an edit to the player when its version is in `ackedVersions`, which the continuation filled, so the player's own edit that cleared a confirmation was announced as the opponent's;
- `createSyncedDraft` counted an update in flight until a `.then` ran, two promise hops after the ack, so the `STATE` that answered the player's last update was ignored, and so was a later `STATE` of the same payload, such as an opponent's edit: the screen kept the player's rules while `rulesVersion` had moved on;
- the same two hops kept `isUpdatePending` true across that `STATE`.

On WebSocket every frame is a separate event-loop task, so the continuation runs between the ack and the `STATE`, and nothing was wrong. A client on polling, the fallback for networks that block WebSocket, showed it.

## Considered options

- **`onAck`, a callback argument of `emitWithAck` (chosen):** the caller names what must happen inside the delivery, the promise stays for everything that does not depend on the order, and the hook is local to the call. The cost is a second way to read the result.
- **The raw ack path in `createSyncedDraft`:** the draft would register its own ack callback. Rejected: the rules store needs the version from the same ack, so two layers would listen to one ack, and `emitWithAck` is the only place that knows `NO_ACK` and `NOT_CONNECTED`.
- **Delaying the `STATE` listeners by a microtask or two:** the notice and the draft would see the continuation first. Rejected: it counts hops of a library's internals, breaks when the packets of a payload number more than the hops, and touches every `STATE` listener for the sake of two.
- **Telling the player's edit from the opponent's by content, not by ack:** compare the snapshot's rules with the draft. Rejected: an opponent can send the same rules, and the notice then credits the wrong player.

## Consequences

- A store that must act before the `STATE` after its command uses `onAck`; one that only reacts to the result keeps `await`. `isConfirmPending`, `isFiring`, `isSurrendering` and the other pending flags stay on `await`: no `STATE` listener reads them, and the view renders after the microtasks.
- `FakeGameSocket` answers as the transport does: `reply(result, ...events)` queues the ack and the events as separate microtasks, so a spec sends a `STATE` in the same payload as the ack. `mockResolvedValue` never calls the hook; `answerWith` replaces it for commands of a synced draft.
- The same-payload order is covered per store (notice attribution, the draft, the version the next `STATE` is compared with) and for the service itself.

## Links

- Added on 2026-12-09 for [#140](https://github.com/fabogit/battleship/issues/140).
- Amends: [ADR-0054](0054-placement-draft-sync.md) (the draft is settled from the ack's delivery), [ADR-0088](0088-rules-change-notices.md) (the ack is told apart before the `STATE`)
- Spec: [Client: Socket service](../client.md#socket-service) · [Client: Rules screen](../client.md#rules-screen)
- Related: [ADR-0035](0035-command-acks.md) (command acks) · [ADR-0047](0047-reply-order.md) (reply order) · [ADR-0056](0056-target-draft.md) (the battle draft)
- Issues: [#140](https://github.com/fabogit/battleship/issues/140)
