---
status: accepted
date: 2026-12-01
---

# ADR-0132: UI animations in plain CSS, with Angular's native `animate.enter` / `animate.leave` where an element's removal needs one

Animations are plain CSS (`@keyframes` and transitions) inside `@media (prefers-reduced-motion: no-preference)`, as the die's tumble already is ([`die.css`](../../packages/client/src/app/shared/die/die.css)). When an element must animate **out** as it leaves the DOM, the client uses Angular's native `animate.enter` / `animate.leave`, which name CSS classes. `@angular/animations` (the `trigger()` API) is not adopted. The evaluation is [#111](https://github.com/fabogit/battleship/issues/111); the shot effects are in [ADR-0133](0133-game-effects.md).

## What the documentation says

- **`@angular/animations` is deprecated.** The guide: "The `@angular/animations` package is deprecated as of v20.2" and the new features "can replace all animations based on `@angular/animations` with plain CSS or JS animation libraries" ([Migrating away from the animations package](https://angular.dev/guide/animations/migration)). The declarations in the installed 22.3.0 package say it for every symbol: "`@deprecated 20.2 Use animate.enter or animate.leave instead. Intent to remove in v23`". The npm registry's `deprecated` field for `@angular/animations@22.3.0` is empty, so the registry does not show it; the guide and the types do. #111 asked for this check.
- **`animate.enter` / `animate.leave` are compiler features, not directives**: "`animate.enter` and `animate.leave` are not directives. They are special API supported directly by the Angular compiler." Angular removes the element when its animation completes ([Animating with CSS](https://angular.dev/guide/animations/css), [Animations](https://angular.dev/guide/animations)). Limits that matter here:
  - a component cannot mix them with legacy animations ("You cannot use legacy animations alongside animate.enter and animate.leave within the same component");
  - a leave animation does not run for the nested components of a parent that is removed ("fire only within the same component template");
  - with the function form (`animate.leave="…"` bound to a handler), the handler must call `animationComplete()`, or Angular removes the element after a default timeout of four seconds (`MAX_ANIMATION_TIMEOUT`);
  - the guide says to use the `prefers-reduced-motion` media query "to ensure no animations play for users that prefer less animation", and gives no example.
- **`<dialog>` has no exit animation to speak of.** MDN: the `::backdrop` "is immediately removed from the DOM when the `<dialog>` is closed, so there is nothing to animate" ([`<dialog>`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog)). The client's two native dialogs open and close without animation, and stay that way.

## Measurements

Throwaway builds at d6776fc with the production `SERVER_URL`; baseline 514.18 kB raw, 133.45 kB estimated transfer.

| Option                                                                          | Initial raw                            | Estimated transfer      |
| ------------------------------------------------------------------------------- | -------------------------------------- | ----------------------- |
| `@angular/animations` 22.3.0, one `trigger()`, `provideAnimations()` (eager)    | +64.55 kB                              | +16.15 kB               |
| The same with `provideAnimationsAsync()`                                        | +9.80 kB, and a lazy chunk of 64.27 kB | +4.12 kB, lazy 17.19 kB |
| Native `animate.enter` / `animate.leave` on one `@if` element, with its CSS     | +9.43 kB                               | +2.41 kB                |
| The same component with a plain `class` instead of the two attributes (control) | +0.74 kB                               | +0.17 kB                |

So the native runtime costs **8.69 kB raw (2.24 kB estimated)**, paid once, as soon as the first `animate.*` attribute is in the app. A CSS `@keyframes` rule costs bytes of CSS only: +0.84 kB raw for the whole shot-effect block of [ADR-0133](0133-game-effects.md).

**Reduced motion with `animate.leave`**, tested in Chromium (Playwright, `reducedMotion` set per context) on a built throwaway page: an element with `animate.enter="in" animate.leave="out"` and its keyframes inside `@media (prefers-reduced-motion: no-preference)` is removed after 386 ms (the 300 ms animation plus a frame) without the preference, and after 115 ms, the first poll, with `reduce`: no animation runs, so nothing waits, and the four-second timeout is not reached. The class-based form therefore needs no `PREFERS_REDUCED_MOTION` check of its own.

## Considered options

- **`@angular/animations`** (`trigger`, `state`, `transition`, `provideAnimationsAsync`): rejected. It is deprecated with a stated removal in v23, which falls in the next Angular major, and costs +64.55 kB eager or +9.80 kB plus a 64.27 kB lazy chunk async.
- **Only CSS, with no `animate.*` at all:** enough for everything that appears or changes in place (a flash on a cell, a pulse on the turn heading, a fade-in of a banner through `@starting-style` or a keyframe on first render). It cannot animate an element that `@if` removes, which needs `animate.leave`. The 8.69 kB is paid only if #40 finds an exit animation worth it; otherwise nothing is added. This is the default.
- **The Web Animations API from code** (`element.animate()`, Baseline widely available since March 2020, [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Element/animate)): a zero-dependency option for effects started by an event, where a class that must be removed afterwards is clumsier. It is the other tool for [ADR-0133](0133-game-effects.md); code-driven motion checks `PREFERS_REDUCED_MOTION` ([`reduced-motion.ts`](../../packages/client/src/app/shared/reduced-motion.ts)).
- **An animation library** (GSAP, Motion): not measured; nothing the app needs is beyond what CSS and WAAPI do for a 10 × 10 grid.

## Consequences

- Rules for [#40](https://github.com/fabogit/battleship/issues/40), and for any later animation:
  - every CSS animation sits inside `@media (prefers-reduced-motion: no-preference)`, so reduced-motion users get the static state, which is already complete (the cell's mark, the live-region sentence);
  - motion changes `transform` and `opacity` only, so nothing shifts the layout; an effect that scales past its element stays inside the board's 1 rem gutter, which is checked at 320 px;
  - effects start from an event, not from a state ([ADR-0133](0133-game-effects.md)).
- `animate.enter` / `animate.leave` are allowed, one component at a time and never beside `trigger()`. The first use adds the 8.69 kB; its ADR amendment or the PR says so.
- The `provideAnimations*` providers are never added, so `@angular/animations` stays out of `package.json`.
- Tests: Angular's `TestBed` disables `animate.*` by default in the test environment ([Animations: testing](https://angular.dev/guide/animations)), so unit tests do not wait for an animation.

## Links

- Added on 2026-12-01 for the UI evaluation ([#111](https://github.com/fabogit/battleship/issues/111)).
- Spec: [Client: Board & interaction](../client.md#board--interaction) (shots, dice) · [ADR-0107](0107-dice-animation-in-the-client.md) (the die, the existing animation)
- Related: [ADR-0133](0133-game-effects.md) · [ADR-0131](0131-angular-material-not-adopted.md)
- Issues: [#111](https://github.com/fabogit/battleship/issues/111) · [#40](https://github.com/fabogit/battleship/issues/40)
