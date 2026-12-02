---
status: accepted
date: 2026-12-01
---

# ADR-0133: Shot effects in CSS on the cell, started by `SHOT_RESOLVED`; Canvas 2D and PixiJS are not adopted

The effects of a shot (a miss's ripple, a hit's flash, a sunk ship's pulse) are CSS animations of `transform` and `opacity` on a pseudo-element of the cell's own `<button>`. They are **started by an event**: a class on the cell, set from `SHOT_RESOLVED` and removed when its animation ends, never by the cell's `data-state`. No canvas layer, no PixiJS, no new dependency. The evaluation is [#111](https://github.com/fabogit/battleship/issues/111); this is the direction [#40](https://github.com/fabogit/battleship/issues/40) builds on, together with [ADR-0132](0132-ui-animations.md) (the rules for motion).

## Why an event, not the state

The cells already carry the state as `data-state` (`empty`, `ship`, `miss`, `hit`, `sunk`; [Client: Board & interaction](../client.md#board--interaction)), so the obvious animation is `button[data-state='hit']::after { animation: … }`. It plays when a shot lands, but it also plays whenever the element's box is rendered again. Tested in Chromium on a minimal page with exactly that rule: the animation starts when the state changes (`currentTime` 0), is gone 900 ms later, and **starts again when the board's container goes `display: none` and back**. The client does that on every narrow screen: the hidden board is `display: none` and the toggle, the turn and the hold of [ADR-0057](0057-battle-layout.md) swap the boards all the time. A reload renders every shot of the snapshot at once. Both would replay the effect of every old hit and miss.

An event does not have that problem. `SHOT_RESOLVED` is "one fired turn, for animation and sound; the next `STATE` carries the same outcome" ([`protocol.ts`](../../packages/core/src/protocol.ts)): the shooter and one result per target, in firing order. The battle view already listens to it for the board hold ([`battle.ts`](../../packages/client/src/app/features/battle/battle.ts), `SHOT_HOLD_MS`, 1.5 s). A reload sends no event, so it plays nothing; a board that is not in view when the event arrives is the one the hold brings forward.

## Measurements

Throwaway builds at d6776fc with the production `SERVER_URL`; baseline 514.18 kB raw, 133.45 kB estimated transfer.

| Option                                                                                                        | Initial raw                                                | Estimated transfer | Notes                                                                  |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------- |
| CSS block in `board-grid.css`: miss ripple, hit flash, sunk pulse, about 45 lines, reduced-motion media query | +0.84 kB                                                   | +0.15 kB           | No new dependency, no extra chunk                                      |
| PixiJS 8.23.0, `import('pixi.js')` in a click handler, an `Application` and one `Graphics`                    | none (512.77 kB, within the build's noise of the baseline) | none               | Lazy chunks only: 919.4 kB raw, 224.2 kB with brotli in total          |
| The same, under a CSP without `'unsafe-eval'`, with `import('pixi.js/unsafe-eval')`                           | none                                                       | none               | Lazy group 931.2 kB raw, 227.2 kB with brotli; plus a type declaration |
| Canvas 2D                                                                                                     | not built                                                  | not built          | No dependency; the code is the client's own                            |

PixiJS with the barrel import `pixi.js`; a narrower import through its extensions would shrink the chunk, and was not tried, since the answer to "do we need it" does not depend on the size.

**PixiJS under a strict CSP** (for [#105](https://github.com/fabogit/battleship/issues/105)), tested in headless Chromium on the built throwaway page, served with `script-src 'self'` and no `'unsafe-eval'`: the renderer fails at start with "Current environment does not allow unsafe-eval, please use pixi.js/unsafe-eval module to enable support." Its shader and uniform sync code is generated with `new Function` (`unsafeEvalSupported()` in the package). With `import 'pixi.js/unsafe-eval'` before the first `Application`, which swaps in static code, the canvas draws under the same policy. The subpath has no type declarations, so it needs a `declare module 'pixi.js/unsafe-eval';`. A CSP that allows `'unsafe-eval'` would also work, and is the worse choice.

## Why CSS first

- **A cell is a DOM element.** The effect is a short flash on one of at most a few cells per turn (a salvo fires up to `shotsAllowed` shots, [ADR-0121](0121-salvo-counter-and-turn-wording.md)), within the 1.5 s `SHOT_HOLD_MS`. `transform` and `opacity` animations on an absolutely positioned pseudo-element of a `position: relative` button run on the compositor and move no layout. The grid already scales its cells with the viewport and with the user's font size (`rem`, [ADR-0042](0042-board-cell-size.md)), so the effect scales with it for free.
- **A canvas layer has to be kept in step with that grid.** It needs the cell geometry on every resize, every change of the root font size, every `display: none` of the hidden board and every device pixel ratio, plus `pointer-events: none` so the DOM cells keep the taps. [#111](https://github.com/fabogit/battleship/issues/111) requires the DOM grid to stay the source of truth for accessibility; with a canvas the visual layer is a second thing to keep right, for effects that last a second.
- **Reduced motion is one media query** around the CSS, with the static state (the mark on the cell, the sentence in the live region, [Client: Board & interaction](../client.md#board--interaction)) complete without it. A canvas needs a check in code, and must draw nothing under the preference.
- **Battery.** An effect that ends in 0.4 to 0.8 s costs nothing between shots. Continuous motion (animated water, ambient particles) is what drains a phone, and is the one thing #111 lists that is not adopted: [#40](https://github.com/fabogit/battleship/issues/40) animates shots, hits and sinks, not the sea. No frame rate was measured on a real phone, since nothing continuous is adopted; the playtest of [#38](https://github.com/fabogit/battleship/issues/38) judges the effects once they exist.

## Considered options

- **State-driven CSS** (`[data-state='hit']::after`): rejected, it replays (above).
- **Canvas 2D over the board:** no dependency and no bundle cost, but the layer synchronisation above for a flash a pseudo-element draws. Revisit if an effect needs per-frame work that CSS cannot express: a particle burst on a sunk ship, an animated water surface.
- **PixiJS:** rejected for now: 227 kB lazy, a CSP workaround (`pixi.js/unsafe-eval`, a declaration and a test that the import stays), and a canvas layer to keep in step, for effects CSS does. It is the next step after Canvas 2D, not before it.
- **SVG overlay** (an `<svg>` on the board with one element per effect): resolution-independent like CSS, but it also needs the geometry in step. No gain over the pseudo-element.
- **Web Animations API from code** (`cell.animate(keyframes, options)` on the fresh cell): equivalent to the class, and handy when the duration or the stagger comes from code. Allowed where it reads better; it checks `PREFERS_REDUCED_MOTION` itself, which the media query in the stylesheet does for the class.

## Consequences

For [#40](https://github.com/fabogit/battleship/issues/40):

- `BoardGrid` takes the cells of the latest shot as an input (for example `freshShots`, the `Coordinate`s of one `SHOT_RESOLVED` for that board) and sets an effect class per result (`miss`, `hit`, `sunk`); the class is removed at `animationend`, or when the next shot arrives. `BoardGrid` still reads no game state ([Client: Board & interaction](../client.md#board--interaction)).
- Effects are at most `SHOT_HOLD_MS` long, in total, for a salvo too: several results in firing order are staggered with a per-cell `animation-delay` that fits the hold.
- **Edge cases to test:** a reload and a rejoin play nothing; a second `STATE` for the same shot does not play it again; a shot brings its own board forward for the hold, even over a board picked by hand ([ADR-0057](0057-battle-layout.md)), so the effect is always on the board in view; the effect fires at `SHOT_RESOLVED` and the cell's mark appears with the next `STATE`, so the effect must not depend on the mark already being there; no horizontal scroll at 320 px with a scaled effect on the last column.
- Effects add no markup: the pseudo-element belongs to the button, so the accessible names and the roving `tabindex` are untouched.
- No dependency, no CSP entry, no bundle work: +0.84 kB raw for the block above.

## Links

- Added on 2026-12-01 for the UI evaluation ([#111](https://github.com/fabogit/battleship/issues/111)).
- Spec: [Client: Board & interaction](../client.md#board--interaction) · [Client: Layout](../client.md#layout)
- Related: [ADR-0132](0132-ui-animations.md) · [ADR-0134](0134-threejs-not-adopted.md) · [ADR-0057](0057-battle-layout.md) (the hold) · [ADR-0042](0042-board-cell-size.md) · [ADR-0121](0121-salvo-counter-and-turn-wording.md)
- Issues: [#111](https://github.com/fabogit/battleship/issues/111) · [#40](https://github.com/fabogit/battleship/issues/40) · [#38](https://github.com/fabogit/battleship/issues/38) · [#105](https://github.com/fabogit/battleship/issues/105)
