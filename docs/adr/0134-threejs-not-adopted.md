---
status: accepted
date: 2026-12-01
---

# ADR-0134: three.js is not adopted

The client does not use three.js, and no prototype was built. [#111](https://github.com/fabogit/battleship/issues/111) allows it "only if a real 3D need appears (water, isometric view)", and the evaluation found none: the game is a 10 × 10 grid of cells that a player reads, taps and hears about through a screen reader, and every effect it needs is a short two-dimensional one ([ADR-0133](0133-game-effects.md)).

## Why there is no 3D need

- **The board is the interface.** It is a grid of `<button>` cells with an accessible name each, a roving `tabindex` and an ARIA `grid` role ([Client: Board & interaction](../client.md#board--interaction)). #111 itself requires the DOM grid to stay the source of truth, with any canvas as a visual layer on top. An isometric or 3D board would be only that layer: it would draw what the DOM already shows, and every tap would still have to be mapped back to a cell.
- **Water** is the one item with a 3D flavour. Animated water is continuous motion, which costs battery on the phones that are the main use case, and is not adopted in any form ([ADR-0133](0133-game-effects.md)). A static water colour is already the cell background.
- **Nothing in #40 or #39 asks for depth.** #40 is shot, hit and sunk feedback and turn changes; #39 is accessibility. A 3D scene helps neither, and makes the second harder.

## What it would cost

Not measured, on purpose: with no need named, a bundle number would only look like a reason. What the official manual says is enough to size the work. three.js does not free GPU memory by itself: "geometries", "materials" and "textures" each need an explicit `dispose()`, and removing a mesh from the scene does not dispose them ([How to dispose of objects](https://threejs.org/manual/en/how-to-dispose-of-objects.html)). A component would also own a `WebGLRenderer`, a render loop that stops when the tab is hidden, a `ResizeObserver` and the `dispose()` on destroy that #111 lists, and the same strict-CSP and reduced-motion work as [ADR-0133](0133-game-effects.md) describes for PixiJS, with a WebGL context to keep alive across the app-switching that mobile players do. The latest release on npm at the time of the evaluation is 0.187.0.

## Considered options

- **A 3D board or water behind the DOM grid:** rejected, see above.
- **A prototype to measure bundle, frame rate and battery on a real phone**, as #111 suggests: skipped. The measurement answers "how much does it cost", and the question that comes first, "what do we need it for", has no answer. No phone measurement was asked of the user.
- **Adopt later:** there is nothing to adopt. If a 3D need is ever named, this ADR is superseded by one that measures it.

## Consequences

- `package.json` is unchanged; nothing is removed or added.
- A feature that wants more than CSS can do starts with Canvas 2D, then PixiJS ([ADR-0133](0133-game-effects.md)), and three.js only after both are shown to fall short.

## Links

- Added on 2026-12-01 for the UI evaluation ([#111](https://github.com/fabogit/battleship/issues/111)).
- Related: [ADR-0133](0133-game-effects.md) · [ADR-0132](0132-ui-animations.md)
- Issues: [#111](https://github.com/fabogit/battleship/issues/111) · [#40](https://github.com/fabogit/battleship/issues/40) · [#39](https://github.com/fabogit/battleship/issues/39)
