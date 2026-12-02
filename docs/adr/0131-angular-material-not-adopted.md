---
status: accepted
date: 2026-12-01
---

# ADR-0131: Angular Material is not adopted

The client keeps its own design system (global styles, one stylesheet per view, lengths in `rem`) and takes no dependency on `@angular/material`. The "app" screens that #111 had in mind (lobby, nickname, dialogs) are 1,349 lines of CSS and 728 lines of templates in total, restyled and re-measured in every milestone; Material would replace the look of 28 buttons, 8 inputs and 2 dialogs for +240 kB of initial JavaScript, in the last milestone, against three open issues that rewrite the same markup. The evaluation is [#111](https://github.com/fabogit/battleship/issues/111); see also [ADR-0130](0130-angular-cdk-not-adopted.md) (the CDK that Material needs).

## Measurements

Throwaway production builds at d6776fc, with `@angular/material` 22.3.0 (peer: `@angular/cdk` 22.3.0, `@angular/core` `^22.0.0 || ^23.0.0`; no `@angular/animations`) and a Sass theme file `mat.theme((color: mat.$azure-palette, typography: system-ui, density: 0))` added to the build's `styles`, each component used in the root template. Baseline: 514.18 kB raw, 133.45 kB estimated transfer.

| Piece (each with the theme)                                       | Initial raw | Estimated transfer |
| ----------------------------------------------------------------- | ----------- | ------------------ |
| Theme only (`mat.theme`, no component): 8.0 kB of CSS             | +8.21 kB    | +0.61 kB           |
| `MatButton`                                                       | +60.84 kB   | +9.46 kB           |
| `MatSlideToggle`                                                  | +56.10 kB   | +9.71 kB           |
| `MatDialog` service                                               | +83.32 kB   | +16.78 kB          |
| `MatFormField` + `MatInput`                                       | +98.17 kB   | +16.01 kB          |
| Button, dialog, form field with input, and slide toggle, together | +239.94 kB  | +38.89 kB          |

The combination (754.12 kB raw) is inside the 1 MB error budget but 254 kB over the 500 kB warning. It would be lazy only in part: the lobby and the nickname form sit on the first screen.

## What it would take

- **A theme in Sass.** Angular's build already carries Sass, so no new tool, but the theme is a Sass file that includes `mat.theme` ([Material theming](https://raw.githubusercontent.com/angular/components/main/guides/theming.md)), which writes CSS variables (`--mat-sys-primary-container`, …) with `light-dark()`, as the client's own tokens do. The two token sets (`--color-*`, `--board-*`, and the `--mat-sys-*` ones) would have to be mapped onto each other, or the board and the rest of the app would carry two palettes. The board, the dice and the dialogs' text stay custom either way.
- **Fonts.** `ng add` puts the Roboto and Material Symbols fonts into `index.html` ([Getting started](https://raw.githubusercontent.com/angular/components/main/guides/getting-started.md)). With `typography: system-ui` and no icons, as measured above, the app needs neither, and the CSP needs no `fonts.googleapis.com` / `fonts.gstatic.com` entries ([#105](https://github.com/fabogit/battleship/issues/105)); that holds only as long as no component that draws an icon is used.
- **CSP.** Material's component styles are Angular component styles, so the policy is the one Angular needs without Material (a nonce or `'unsafe-inline'` for `style-src`, [Angular security: CSP](https://angular.dev/best-practices/security)). Material's source in `node_modules` names no font host and no script, and the CDK sets the `CSP_NONCE` on the one `<style>` element it inserts.
- **Signal Forms** ([ADR-0051](0051-signal-forms.md)). Checked in a throwaway spec: `<input matInput [formField]="form.nickname">` inside a `<mat-form-field>` binds the model both ways (the `[formField]` directive provides `NgControl`, which `MatInput` injects). So the nickname form could use Material; that is a statement about feasibility, not a reason to do it.
- **Disabled but focusable** ([ADR-0050](0050-entry-before-connection.md)). The client's convention keeps an inactive button in the tab order with `aria-disabled`. Material's buttons have a `disabledInteractive` input for that, which sets `aria-disabled="true"` ([Button](https://raw.githubusercontent.com/angular/components/main/src/material/button/button.md)); the 28 buttons would each need it, and the dock, the board toggle and the rematch toggles ([ADR-0126](0126-leaving-the-page-at-game-over.md)) have `aria-pressed` states the Material components do not draw.

## Why not

- **Cost against the benefit, in the last milestone.** The layout is measured to the pixel at 320 × 568, 360 × 640, 390 × 844 and 1280 × 800 (bottom edge of "Fire" and "Confirm fleet", [Client: Layout](../client.md#layout)) and the e2e `layout.spec.ts` guards it. Material's buttons and fields have their own heights, paddings and densities; every number in that section would be measured again, with 20-letter nicknames in DejaVu Sans as well, and the overflow rule of [ADR-0126](0126-leaving-the-page-at-game-over.md) rechecked inside Material's flex rows.
- **Conflicts with the issues that follow.**
  - [#37](https://github.com/fabogit/battleship/issues/37) (i18n) moves every word out of the templates into per-locale objects ([ADR-0018](0018-i18n.md)); restyling the same templates in the same weeks doubles the merge surface.
  - [#39](https://github.com/fabogit/battleship/issues/39) (accessibility) is a list of focus and live-region fixes on the client's own markup (one lock button whose label follows `isConfirmed()`, `h1` focus on phase changes). Material changes that markup (an extra wrapper, ripple and state layers inside the button), so the pass would be done on one DOM and the review of it on another.
  - [#40](https://github.com/fabogit/battleship/issues/40) (animations) adds effects to the board and the turn heading, which Material does not style; Material's ripples and state layers would animate everything else, and each needs a `prefers-reduced-motion` check ([ADR-0132](0132-ui-animations.md)).
- **What it would give**: consistent, tested form fields, buttons and dialogs. The app has two forms (the nickname and the rules screen, which uses native inputs on purpose, [ADR-0087](0087-rules-controls-as-native-inputs.md)), two native dialogs, and a board that is custom either way. A polished look is a CSS task of the same size as the restyle Material would force.
- **A later adoption does not get cheaper.** The views are finished, so the restyle only grows with every test and measurement added to them. If a visual refresh is wanted after M5, it is a project of its own against the then-current screens.

## Considered options

- **Adopt Material for the app parts, the board custom** (the plan in #111): the +240 kB and the restyle above, for screens that are small and finished.
- **Adopt only the theme and tokens, not the components:** the 8 kB of CSS variables without the components maps Material's palette onto our views and gives nothing a few custom properties do not; the app already derives its colours from `light-dark()` tokens.
- **Prebuilt theme CSS:** a single stylesheet with no Sass step, but the same component code, and fixed colours that do not follow `color-scheme` the client already supports.
- **Another component library** (PrimeNG, Spartan, …): not measured. Each brings its own design language over the same restyle, and the #111 question was Angular's own.

## Consequences

- `package.json` is unchanged. The design system stays in the global styles and the views' stylesheets, with its `rem` convention.
- A polish pass on the existing CSS (spacing, type scale, states) is a task for [#40](https://github.com/fabogit/battleship/issues/40) or a later issue if the user asks; it needs no library.
- Re-opening this needs a screen Material builds well that the app lacks (a data table, a date picker, a tree) and a milestone with room to restyle.

## Links

- Added on 2026-12-01 for the UI evaluation ([#111](https://github.com/fabogit/battleship/issues/111)).
- Spec: [Client: Layout](../client.md#layout)
- Related: [ADR-0130](0130-angular-cdk-not-adopted.md) · [ADR-0050](0050-entry-before-connection.md) · [ADR-0051](0051-signal-forms.md) · [ADR-0087](0087-rules-controls-as-native-inputs.md) · [ADR-0018](0018-i18n.md)
- Issues: [#111](https://github.com/fabogit/battleship/issues/111) · [#37](https://github.com/fabogit/battleship/issues/37) · [#39](https://github.com/fabogit/battleship/issues/39) · [#40](https://github.com/fabogit/battleship/issues/40) · [#105](https://github.com/fabogit/battleship/issues/105)
