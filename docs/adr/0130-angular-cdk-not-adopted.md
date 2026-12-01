---
status: accepted
date: 2026-12-01
---

# ADR-0130: Angular CDK is not adopted

The client takes no dependency on `@angular/cdk`: not drag and drop for placement, not the overlay or dialog, not the a11y utilities. What [#39](https://github.com/fabogit/battleship/issues/39) needs (focus management, live regions, a focus trap) is already native or a few lines of the client's own, and each CDK piece costs more initial bundle than the code it would replace. The evaluation is [#111](https://github.com/fabogit/battleship/issues/111); the other candidates are [ADR-0131](0131-angular-material-not-adopted.md) (Material), [ADR-0132](0132-ui-animations.md), [ADR-0133](0133-game-effects.md) and [ADR-0134](0134-threejs-not-adopted.md).

## Measurements

Throwaway production builds on `main` at d6776fc (Angular 22.2.1, `@angular/cdk` 22.3.0, which accepts `@angular/core` `^22.0.0 || ^23.0.0`), with the production `SERVER_URL`, one piece at a time, each used by a component in the root template so it cannot be tree-shaken away. Baseline: 514.18 kB raw, 133.45 kB estimated transfer. Nothing here was pushed.

| Piece                                    | Initial raw | Estimated transfer |
| ---------------------------------------- | ----------- | ------------------ |
| `LiveAnnouncer`                          | +9.54 kB    | +2.83 kB           |
| `FocusMonitor`                           | +8.61 kB    | +2.18 kB           |
| `cdkTrapFocus`                           | +9.76 kB    | +2.12 kB           |
| The three `a11y` pieces together         | +26.33 kB   | +6.66 kB           |
| `Overlay` (with `ComponentPortal`)       | +49.48 kB   | +11.02 kB          |
| `Dialog` service                         | +57.72 kB   | +12.93 kB          |
| Drag and drop (`CdkDrag`, `CdkDropList`) | +66.41 kB   | +14.97 kB          |

The initial bundle is already 14.18 kB over the 500 kB warning ([Roadmap: Open risks](../roadmap.md#open-risks)), and bundle work waits for [#63](https://github.com/fabogit/battleship/issues/63). Each piece above would be lazy-loadable only at the cost of the stale-chunk handling #63 still has to design.

## What each piece would replace

- **Dialog, overlay, focus trap.** The client's two modal dialogs (the share dialog in `features/lobby`, and the surrender and leave confirmation in `features/battle`, one element worded two ways) use the native `<dialog>` with `showModal()` ([ADR-0116](0116-surrender-keeps-the-seat.md), [ADR-0117](0117-leave-guard.md)). MDN: with `showModal()` "everything outside the modal dialog is inert", the browser provides that, and "a dialog invoked by the `showModal()` method can be dismissed by pressing the Esc key" ([`<dialog>`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog)). That is what `cdkTrapFocus` and the CDK `Dialog` add on top of a bare overlay. There is nothing in the app that is neither a modal nor in-flow: no menu, tooltip, select or popover.
- **`LiveAnnouncer`.** #39 wants a shell-level polite region ("Grace joined. Place your fleet."). The views already keep their own `aria-live` regions ([Client: Board & interaction](../client.md#board--interaction)); a shell region is one element and one signal, which a component of the client's own provides in about 20 lines. The CDK documents `LiveAnnouncer` as "used to announce messages for screen-reader users using an `aria-live` region" ([CDK a11y](https://raw.githubusercontent.com/angular/components/main/src/cdk/a11y/a11y.md)); 9.5 kB for that is the price of not writing the element.
- **`FocusMonitor`.** The client needs no "how did focus arrive" information. `:focus-visible` styles the ring ([`styles.css`](../../packages/client/src/styles.css)), and focus restoration (#39) is `element.focus()` after a render.
- **Drag and drop for placement** (the only candidate in #111 with a user-visible feature behind it) is not adopted, for four reasons:
  - **No keyboard.** The package has no key handling in drag and drop: no `keydown` appears in `drag-drop.mjs` or in its chunks, and the guide has nothing on keyboard or accessibility ([Drag and drop](https://angular.dev/guide/drag-drop)). Placement is by tap today, which is the accessible path ([ADR-0053](0053-placement-taps.md)); drag would be an extra layered on it, and the tap path must stay anyway.
  - **No cell snapping.** `cdkDrag` moves freely by pixels. A sortable list does not apply to a 10 × 10 CSS grid of buttons ("the drop list works only in one direction", per the same guide); the drop-to-cell mapping and the rotation while dragging would be the client's own code.
  - **Touch is the main use case**, where the guide's own advice is a start delay (`cdkDragStartDelay`) because a drag can start by accident while scrolling.
  - **Cost**: +66.41 kB raw, the largest of all the CDK pieces, for a desktop-only extra ([#38](https://github.com/fabogit/battleship/issues/38) judges the phones).
- **Content Security Policy** (for [#105](https://github.com/fabogit/battleship/issues/105)). The CDK adds nothing the app does not already need: its drag and drop sets styles through the CSSOM (`element.style.width = …`), which a `style-src` without `'unsafe-inline'` allows; its breakpoint observer inserts a `<style>` element with the `CSP_NONCE` when one is provided. Angular's own component styles are `<style>` elements, which need `'unsafe-inline'` or a nonce whatever is adopted ([Angular security: CSP](https://angular.dev/best-practices/security)).

## Considered options

- **Adopt `@angular/cdk/a11y` only** (`LiveAnnouncer`, `FocusMonitor`, `cdkTrapFocus`): +26.33 kB raw for three utilities the native elements and a few lines cover. Rejected; revisit if a component appears that needs a roving-focus list, a listbox or a menu (`ListKeyManager`, `cdk/listbox`, `cdk/menu`), which are the parts that are hard to get right by hand and that the app does not have.
- **Adopt the CDK `Dialog`** for the two dialogs: +57.72 kB raw to replace a browser feature that already traps focus, closes on Esc and returns focus; the app's dialogs also carry specific focus rules (first focus on "Keep playing", the heading when the match ends under the dialog) that a library would not change.
- **Adopt drag and drop later as a desktop extra** (the plan in [Client: Board & interaction](../client.md#board--interaction)): if it is ever asked for, Pointer Events on the existing cells give the same result with the snapping the CDK lacks, and add no dependency. The sentence in `client.md` is updated to say so.
- **Adopt the CDK as the base for Material** ([ADR-0131](0131-angular-material-not-adopted.md)): moot, since Material is not adopted.

## Consequences

- `package.json` is unchanged; #39 is implemented with the native `<dialog>`, `element.focus()` and its own shell live region. [#39](https://github.com/fabogit/battleship/issues/39) gets a scope comment saying so.
- The CDK stays out of the 500 kB question: nothing to remove at #63.
- Re-opening this needs a named component that the native elements do not cover, measured against the table above.

## Links

- Added on 2026-12-01 for the UI evaluation ([#111](https://github.com/fabogit/battleship/issues/111)).
- Spec: [Client: Board & interaction](../client.md#board--interaction)
- Related: [ADR-0053](0053-placement-taps.md) (placement by taps) · [ADR-0116](0116-surrender-keeps-the-seat.md) and [ADR-0117](0117-leave-guard.md) (the native dialogs) · [ADR-0131](0131-angular-material-not-adopted.md)
- Issues: [#111](https://github.com/fabogit/battleship/issues/111) · [#39](https://github.com/fabogit/battleship/issues/39) · [#63](https://github.com/fabogit/battleship/issues/63) · [#105](https://github.com/fabogit/battleship/issues/105)
