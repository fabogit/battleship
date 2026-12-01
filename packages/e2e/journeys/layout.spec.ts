import { NICKNAME_MAX_LENGTH, REMATCH_CHOICES } from '@battleship/core';
import type { BrowserContextOptions, Locator, Page } from '@playwright/test';

import { SURRENDER_PROMPTS } from '../../client/src/app/features/battle/battle-store';
import { BATTLE_TEXT } from '../../client/src/app/features/battle/battle.text';
import { LOBBY_TEXT } from '../../client/src/app/features/lobby/lobby.text';
import { PLACEMENT_TEXT } from '../../client/src/app/features/placement/placement.text';
import { PRESENCE_TEXT } from '../../client/src/app/features/presence/presence.text';
import { ROOM_TEXT } from '../../client/src/app/features/room/room.text';
import { RULES_TEXT } from '../../client/src/app/features/rules/rules.text';
import { test, expect } from '../src/fixtures.ts';
import {
  STARTS_IN,
  agreeOnRules,
  board,
  cell,
  confirmRandomFleet,
  createRoom,
  endStartCountdown,
  escape,
  fire,
  firstShooter,
  joinRoom,
  mainHeading,
  placementTimer,
  startBattle,
  turnHeadings,
  turnTimer,
} from '../src/flows.ts';

/**
 * The smallest phone the layout supports, held as a phone, and a laptop screen (#53 F1, F4). Every main action is in
 * view at the top of the page, with no scroll, together with the countdowns (#31): "Leave room" beside the heading
 * (ADR-0080), "Confirm rules", the placement deadline and "Confirm fleet" above the board, and in the battle the turn
 * timer beside the heading with "Fire" under Enemy waters.
 */
const SCREENS = [
  { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true },
  { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
] as const;

/** Both color schemes: the dark one has its own palette, not its own layout, but a regression may hide in either. */
const COLOR_SCHEMES = ['light', 'dark'] as const;

/**
 * The two smallest phones held upright, the second one exactly 640 px tall (#54 F2): with the opponent away, the battle's
 * compact banner (ADR-0110) sits above the battle view.
 */
const PHONES = [
  { width: 320, height: 568 },
  { width: 360, height: 640 },
] as const;

/**
 * Nicknames as long as allowed (`NICKNAME_MAX_LENGTH`), of the widest letter and with no space: the compact banner's
 * sentence names the opponent, and such a nickname is wider than the banner's text at phone width in any font, so the
 * banner only fits its place when it cuts the nickname on one line (ADR-0110). The battle's heading, status, feedback and
 * dialog break it instead (ADR-0126, #55). Both are W's, since the dice decide which player goes away or waits for the
 * other's turn; the last letter tells them apart.
 */
const LONGEST_NICKNAMES = ['WWWWWWWWWWWWWWWWWWWW', 'WWWWWWWWWWWWWWWWWWWM'] as const;

/**
 * Asserts that the page does not scroll sideways.
 * @param page The page.
 * @param view The view, for the failure message.
 */
async function expectNoHorizontalScroll(page: Page, view: string): Promise<void> {
  await expect
    .poll(
      () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      `${view}: page width beyond the viewport, in px`,
    )
    .toBe(0);
}

/**
 * Asserts that a control is whole inside the viewport at the top of the page, with no scroll and no ancestor clipping
 * it.
 * @param control The control.
 * @param what The control and where it is, for the failure message.
 */
async function expectInView(control: Locator, what: string): Promise<void> {
  await control.page().evaluate(() => {
    window.scrollTo(0, 0);
  });
  await expect(control, `${what}, at the top of the page`).toBeInViewport({ ratio: 1 });
}

/**
 * Asserts that a text ends inside the content box of `main`, wherever it wraps: a line of a word wider than the screen
 * runs on past the right edge without scrolling the page, when its element is cut off or sits in a scroll container
 * (#55).
 * @param element The element holding the text.
 * @param what The element and where it is, for the failure message.
 */
async function expectTextWithinMain(element: Locator, what: string): Promise<void> {
  await expect
    .poll(
      () =>
        element.evaluate((node) => {
          const main = node.closest('main');
          if (main === null) {
            return Number.NaN;
          }
          const textRange = document.createRange();
          textRange.selectNodeContents(node);
          const content = main.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(main).paddingRight);
          return Math.ceil(textRange.getBoundingClientRect().right - content);
        }),
      `${what}: text beyond the right edge of main's content box, in px`,
    )
    .toBeLessThanOrEqual(0);
}

for (const screen of SCREENS) {
  for (const colorScheme of COLOR_SCHEMES) {
    const { width, height } = screen.viewport;
    test(`layout at ${String(width)}×${String(height)}, ${colorScheme}`, async ({ openPlayer, skipServerClock }) => {
      const options: BrowserContextOptions = {
        viewport: screen.viewport,
        isMobile: screen.isMobile,
        hasTouch: screen.hasTouch,
        colorScheme,
        permissions: ['clipboard-read', 'clipboard-write'],
      };
      const ada = await openPlayer('Ada', options);
      const grace = await openPlayer('Grace', options);
      // A share sheet that never opens, as on desktop Linux: the lobby falls back to its dialog, with "Other apps…".
      await ada.context.addInitScript(() => {
        navigator.share = () => Promise.reject(new DOMException('No share sheet', 'NotAllowedError'));
      });

      const roomUrl = await createRoom(ada);
      const leave = ada.page.getByRole('button', { name: ROOM_TEXT.leave });
      await expectNoHorizontalScroll(ada.page, 'lobby');
      await expectInView(leave, '"Leave room" in the lobby');

      await ada.page.getByRole('button', { name: LOBBY_TEXT.share }).click();
      const dialog = ada.page.getByRole('dialog', { name: LOBBY_TEXT.dialogHeading });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: LOBBY_TEXT.copy }).click();
      await expect(dialog.getByText(LOBBY_TEXT.copied)).toBeVisible();
      // The dialog does not scroll: everything in it is in view as it opens.
      await expect
        .poll(
          () => dialog.evaluate((element) => element.scrollHeight - element.clientHeight),
          'share dialog content beyond its height, in px',
        )
        .toBe(0);
      for (const [what, control] of [
        ['the QR code', dialog.getByRole('img', { name: LOBBY_TEXT.codeLabel(roomUrl) })],
        ['"Copy link"', dialog.getByRole('button', { name: LOBBY_TEXT.copy })],
        ['"Other apps…"', dialog.getByRole('button', { name: LOBBY_TEXT.otherApps })],
        ['"Close"', dialog.getByRole('button', { name: LOBBY_TEXT.close })],
        ['"Link copied."', dialog.getByText(LOBBY_TEXT.copied)],
      ] as const) {
        await expect(control, `${what} in the share dialog`).toBeInViewport({ ratio: 1 });
      }
      await dialog.getByRole('button', { name: LOBBY_TEXT.close }).click();
      await expect(dialog).toBeHidden();

      await joinRoom(grace, roomUrl);
      await expect(mainHeading(ada.page)).toHaveText(RULES_TEXT.heading);
      await expectNoHorizontalScroll(ada.page, 'rules');
      await expectInView(leave, '"Leave room" on the rules screen');
      await expectInView(
        ada.page.getByRole('button', { name: RULES_TEXT.confirm }),
        '"Confirm rules" on the rules screen',
      );

      await agreeOnRules([ada, grace]);
      await expectNoHorizontalScroll(ada.page, 'placement');
      await expectInView(leave, '"Leave room" in placement');
      await expectInView(placementTimer(ada.page), 'the deadline in placement');
      await expectInView(
        ada.page.getByRole('button', { name: PLACEMENT_TEXT.confirm }),
        '"Confirm fleet" in placement',
      );

      await confirmRandomFleet(ada);
      await confirmRandomFleet(grace);
      await expectInView(ada.page.getByText(STARTS_IN), 'the start countdown in placement');
      await endStartCountdown([ada, grace], skipServerClock);
      await expect(mainHeading(ada.page)).toHaveText(turnHeadings(grace));
      await expect(turnTimer(ada.page)).toBeVisible();
      await expectNoHorizontalScroll(ada.page, 'battle');
      if (screen.isMobile) {
        // One board at a time on a narrow screen; Fire sits under Enemy waters.
        await ada.page.getByRole('button', { name: BATTLE_TEXT.enemyWaters, exact: true }).click();
      }
      await expectInView(turnTimer(ada.page), 'the turn timer');
      await expectInView(ada.page.getByRole('button', { name: BATTLE_TEXT.fire, exact: true }), '"Fire"');
    });
  }
}

for (const viewport of PHONES) {
  const { width, height } = viewport;
  test(`"Fire" with the opponent away at ${String(width)}×${String(height)}`, async ({
    openPlayer,
    skipServerClock,
  }) => {
    const options: BrowserContextOptions = { viewport, isMobile: true, hasTouch: true };
    const [creatorName, joinerName] = LONGEST_NICKNAMES;
    expect([creatorName.length, joinerName.length]).toEqual([NICKNAME_MAX_LENGTH, NICKNAME_MAX_LENGTH]);
    const creator = await openPlayer(creatorName, options);
    const joiner = await openPlayer(joinerName, options);
    await startBattle(creator, joiner, skipServerClock);
    const shooter = await firstShooter([creator, joiner]);
    const opponent = shooter === creator ? joiner : creator;
    const { page } = shooter;
    await expect(turnTimer(page)).toBeVisible();
    await page.getByRole('button', { name: BATTLE_TEXT.enemyWaters, exact: true }).click();
    await cell(board(page, BATTLE_TEXT.enemyWaters), 'E5').click();

    // The match pauses, and the player whose turn it is may still fire (ADR-0074).
    await opponent.page.close();
    const countdown = new RegExp(`^${escape(PRESENCE_TEXT.forfeitsMatch('@')).replace('@', '\\d+:\\d{2}')}$`);
    await expect(page.getByRole('timer').filter({ hasText: countdown })).toBeVisible();
    const fire = page.getByRole('button', { name: BATTLE_TEXT.fire, exact: true });
    await expectNoHorizontalScroll(page, 'battle, opponent away');
    await expectInView(page.getByRole('button', { name: PRESENCE_TEXT.resume }), '"Resume match"');
    await expectInView(fire, '"Fire" with the match paused');

    await page.getByRole('button', { name: PRESENCE_TEXT.resume }).click();
    await expectInView(page.getByRole('button', { name: PRESENCE_TEXT.pause }), '"Pause match"');
    await expectInView(fire, '"Fire" with the match running');
    await expect(fire).not.toHaveAttribute('aria-disabled');
  });
}

for (const viewport of PHONES) {
  const { width, height } = viewport;
  test(`the opponent's turn at ${String(width)}×${String(height)}`, async ({ openPlayer, skipServerClock }) => {
    const options: BrowserContextOptions = { viewport, isMobile: true, hasTouch: true };
    const [creatorName, joinerName] = LONGEST_NICKNAMES;
    const creator = await openPlayer(creatorName, options);
    const joiner = await openPlayer(joinerName, options);
    await startBattle(creator, joiner, skipServerClock);
    // The dice pick the shooter: the other page shows the opponent's turn, so both pages cover it whoever starts.
    const shooter = await firstShooter([creator, joiner]);
    const waiter = shooter === creator ? joiner : creator;
    await expect(turnTimer(waiter.page)).toBeVisible();

    // The heading breaks a nickname too wide for the screen, and still names the opponent whole for assistive technologies.
    await expect(mainHeading(waiter.page)).toHaveText(BATTLE_TEXT.opponentTurn(shooter.nickname));
    await expect(mainHeading(waiter.page)).toHaveAccessibleName(BATTLE_TEXT.opponentTurn(shooter.nickname));
    await expectNoHorizontalScroll(waiter.page, "battle, the opponent's turn");
    await expectNoHorizontalScroll(shooter.page, 'battle, your turn');
    await expectInView(turnTimer(waiter.page), "the turn timer on the opponent's turn");

    // The shot's line names the shooter, and the surrender dialog opens on top of it: both break the nickname (#55).
    await fire(shooter, 'J10');
    const feedback = waiter.page.locator('main .feedback');
    await expect(feedback).toContainText('J10');
    await expectTextWithinMain(feedback, "the opponent's shot");
    await waiter.page.getByRole('button', { name: BATTLE_TEXT.surrender, exact: true }).click();
    const dialog = waiter.page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect
      .poll(
        () => dialog.evaluate((element) => element.scrollWidth - element.clientWidth),
        'surrender dialog content beyond its width, in px',
      )
      .toBe(0);
  });
}

for (const viewport of PHONES) {
  const { width, height } = viewport;
  test(`the rules screen at ${String(width)}×${String(height)}`, async ({ openPlayer }) => {
    const options: BrowserContextOptions = { viewport, isMobile: true, hasTouch: true };
    const [creatorName, joinerName] = LONGEST_NICKNAMES;
    const creator = await openPlayer(creatorName, options);
    const joiner = await openPlayer(joinerName, options);
    await joinRoom(joiner, await createRoom(creator));

    // Each page's list of confirmations names the other player, in a list item (#55).
    for (const [player, opponent] of [
      [creator, joiner],
      [joiner, creator],
    ] as const) {
      await expect(
        player.page.getByText(RULES_TEXT.confirmation(opponent.nickname, false), { exact: true }),
      ).toBeVisible();
      await expectNoHorizontalScroll(player.page, 'the rules screen');
    }
  });
}

for (const viewport of PHONES) {
  const { width, height } = viewport;
  test(`the waiting screen after the opponent left at ${String(width)}×${String(height)}`, async ({
    openPlayer,
    skipServerClock,
  }) => {
    const options: BrowserContextOptions = { viewport, isMobile: true, hasTouch: true };
    const [creatorName, joinerName] = LONGEST_NICKNAMES;
    const creator = await openPlayer(creatorName, options);
    const joiner = await openPlayer(joinerName, options);
    await startBattle(creator, joiner, skipServerClock);
    await joiner.page.getByRole('button', { name: BATTLE_TEXT.surrender, exact: true }).click();
    await joiner.page
      .getByRole('dialog')
      .getByRole('button', { name: BATTLE_TEXT.surrenderPrompts[SURRENDER_PROMPTS.SURRENDER].confirm })
      .click();
    await expect(mainHeading(creator.page)).toHaveText(BATTLE_TEXT.wonHeading);
    await joiner.page.getByRole('link', { name: 'Battleship' }).click();

    // The lobby names the departed opponent twice, in the presence line and in the last match's result (ADR-0126).
    const { page } = creator;
    await expect(mainHeading(page)).toHaveText(LOBBY_TEXT.heading);
    await expect(page.getByText(PRESENCE_TEXT.departed(joinerName))).toBeVisible();
    await expectNoHorizontalScroll(page, 'the waiting screen after the opponent left');
  });
}

for (const viewport of PHONES) {
  const { width, height } = viewport;
  test(`the game-over choices at ${String(width)}×${String(height)}`, async ({ openPlayer, skipServerClock }) => {
    const options: BrowserContextOptions = { viewport, isMobile: true, hasTouch: true };
    const [creatorName, joinerName] = LONGEST_NICKNAMES;
    const creator = await openPlayer(creatorName, options);
    const joiner = await openPlayer(joinerName, options);
    await startBattle(creator, joiner, skipServerClock);
    await joiner.page.getByRole('button', { name: BATTLE_TEXT.surrender, exact: true }).click();
    await joiner.page
      .getByRole('dialog')
      .getByRole('button', { name: BATTLE_TEXT.surrenderPrompts[SURRENDER_PROMPTS.SURRENDER].confirm })
      .click();
    const { page } = creator;
    await expect(mainHeading(page)).toHaveText(BATTLE_TEXT.wonHeading);
    // The opponent's choice adds no line: the controls' height stays the same whatever is chosen (ADR-0126).
    await joiner.page.getByRole('button', { name: BATTLE_TEXT.rematch.changeRules, exact: true }).click();
    await expect(page.getByText(BATTLE_TEXT.rematch.theirs(joinerName, REMATCH_CHOICES.CHANGE_RULES))).toBeVisible();

    await expectNoHorizontalScroll(page, 'game over');
    for (const [what, name] of [
      ['"Play again"', BATTLE_TEXT.rematch.playAgain],
      ['"Change rules"', BATTLE_TEXT.rematch.changeRules],
    ] as const) {
      await expectInView(page.getByRole('button', { name, exact: true }), `${what} at game over`);
    }
    await expect(page.getByRole('link', { name: BATTLE_TEXT.rematch.leave })).toBeVisible();
  });
}
