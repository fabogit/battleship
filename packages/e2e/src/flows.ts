// Steps the journeys share: entering a room, agreeing on the rules, placing a fleet, firing. Selectors go by ARIA role and the client's own
// text constants, imported from its sources, so a reworded label changes the journeys with it.

import {
  BOARD_SIZE,
  DEFAULT_RULES,
  DICE_ANIMATION_MS,
  GAME_OVER_TTL_MS,
  MAX_ROOM_AGE_MS,
  NEGOTIATION_TTL_MS,
  ORIENTATIONS,
  SHIP_TYPES,
  START_COUNTDOWN_MS,
  WAITING_TTL_MS,
  type ShipType,
  type TimeoutAction,
} from '@battleship/core';
import type { Locator, Page } from '@playwright/test';

import { BATTLE_TEXT } from '../../client/src/app/features/battle/battle.text';
import { HOME_TEXT } from '../../client/src/app/features/home/home.text';
import { LOBBY_TEXT } from '../../client/src/app/features/lobby/lobby.text';
import { PLACEMENT_TEXT } from '../../client/src/app/features/placement/placement.text';
import { ROOM_TEXT, type ClosedRoomTimes } from '../../client/src/app/features/room/room.text';
import { RULES_TEXT } from '../../client/src/app/features/rules/rules.text';
import { BOARD_GRID_TEXT } from '../../client/src/app/shared/board-grid/board-grid.text';
import { formatCoordinate } from '../../client/src/app/shared/board-grid/coordinates';
import { wholeHours, wholeMinutes } from '../../client/src/app/shared/countdown';
import { NICKNAME_FORM_TEXT } from '../../client/src/app/shared/nickname-form/nickname-form.text';
import type { MatchResult } from '../../client/src/app/core/game-state';
import { expect, type JourneyFixtures, type Player } from './fixtures.ts';

/** Every cell name of the board, row by row: `A1` … `J10`. */
export const ALL_CELLS: readonly string[] = Array.from({ length: BOARD_SIZE * BOARD_SIZE }, (_, index) =>
  formatCoordinate({ x: index % BOARD_SIZE, y: Math.floor(index / BOARD_SIZE) }),
);

/** The start countdown's timer in placement while seconds are left, whatever they are: "The match starts in 3 s". */
export const STARTS_IN: RegExp = new RegExp(escape(PLACEMENT_TEXT.startsIn(1)).replace('1', '\\d+'));

/**
 * The page's main heading: the screen's title, or whose turn it is during the battle.
 * @param page The player's page.
 * @returns Its `h1`.
 */
export function mainHeading(page: Page): Locator {
  return page.getByRole('heading', { level: 1 });
}

/**
 * A board of the placement or battle view.
 * @param page The player's page.
 * @param name The board's accessible name: `BATTLE_TEXT.myFleet` (also the placement board) or `.enemyWaters`.
 * @returns The grid.
 */
export function board(page: Page, name: string): Locator {
  return page.getByRole('grid', { name, exact: true });
}

/**
 * One cell of a board, by name, whatever its state.
 * @param grid The board.
 * @param cell The cell's name, e.g. `B7`.
 * @returns The cell's button, named `B7` or `B7, <state>…` (`cellLabel`).
 */
export function cell(grid: Locator, cell: string): Locator {
  return grid.getByRole('button', { name: new RegExp(`^${cell}(,|$)`) });
}

/**
 * Reads the accessible names of a board's cells, as a screen reader would get them: `B7`, `B7, ship`, `B7, hit`, ….
 * @param grid The board, once it shows.
 * @returns The 100 names, row by row.
 */
export async function cellLabels(grid: Locator): Promise<string[]> {
  await expect(grid.getByRole('button')).toHaveCount(ALL_CELLS.length);
  return grid
    .getByRole('button')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') ?? ''));
}

/**
 * Lists the cells of a board that show an intact ship.
 * @param grid The board, once it shows.
 * @returns Their names, e.g. `B7`, row by row: 17 on a fresh fleet.
 */
export async function shipCells(grid: Locator): Promise<string[]> {
  const suffix = `, ${BOARD_GRID_TEXT.states.ship ?? ''}`;
  return (await cellLabels(grid))
    .filter((label) => label.endsWith(suffix))
    .map((label) => label.slice(0, -suffix.length));
}

/** The words a cell's name gets once a shot landed on it: `miss`, `hit` or `sunk`. */
const SHOT_OUTCOME_WORDS: readonly string[] = [
  BOARD_GRID_TEXT.states.miss,
  BOARD_GRID_TEXT.states.hit,
  BOARD_GRID_TEXT.states.sunk,
].filter((word) => word !== null);

/**
 * Lists the cells of a board that a shot has landed on, whatever it found.
 * @param grid The board, once it shows.
 * @returns Their names, e.g. `B7`, row by row.
 */
export async function firedCells(grid: Locator): Promise<string[]> {
  return (await cellLabels(grid))
    .filter((label) => SHOT_OUTCOME_WORDS.some((outcome) => label.endsWith(`, ${outcome}`)))
    .map((label) => label.slice(0, label.indexOf(',')));
}

/**
 * Creates a room from the home screen and waits for the lobby.
 * @param player The creator, on a blank page.
 * @returns The room's link, as the lobby shows it.
 */
export async function createRoom(player: Player): Promise<string> {
  const { page } = player;
  await page.goto('/');
  await page.getByLabel(NICKNAME_FORM_TEXT.label).fill(player.nickname);
  // Disabled (`aria-disabled`) until the socket connects; `click` waits for it.
  await page.getByRole('button', { name: HOME_TEXT.create }).click();
  await expect(mainHeading(page)).toHaveText(LOBBY_TEXT.heading);
  return page.getByRole('textbox', { name: LOBBY_TEXT.linkLabel }).inputValue();
}

/**
 * Opens a room's link and takes its free seat, which starts rules negotiation.
 * @param player The joiner, on any page.
 * @param roomUrl The link the creator shares.
 */
export async function joinRoom(player: Player, roomUrl: string): Promise<void> {
  const { page } = player;
  await page.goto(roomUrl);
  await expect(mainHeading(page)).toHaveText(ROOM_TEXT.joinHeading);
  await page.getByLabel(NICKNAME_FORM_TEXT.label).fill(player.nickname);
  await page.getByRole('button', { name: ROOM_TEXT.join }).click();
  await expect(mainHeading(page)).toHaveText(RULES_TEXT.heading);
}

/**
 * Both players confirm the rules on screen, one after the other, which starts placement (ADR-0003).
 * @param players The two players, both on the rules screen.
 */
export async function agreeOnRules(players: readonly [Player, Player]): Promise<void> {
  for (const { page } of players) {
    await expect(mainHeading(page)).toHaveText(RULES_TEXT.heading);
    // Disabled while an edit or a confirmation is on its way; `click` waits for it.
    await page.getByRole('button', { name: RULES_TEXT.confirm }).click();
  }
  for (const { page } of players) {
    await expect(mainHeading(page)).toHaveText(PLACEMENT_TEXT.heading);
  }
}

/**
 * Creates a room, joins it and agrees on the rules: the shortest way into placement.
 * @param creator The player who creates the room and sits in `P1`.
 * @param joiner The player who joins it.
 * @param timeoutAction What a turn that runs out of time does; any other than the default is picked by the creator,
 * and the joiner sees it before both confirm.
 * @returns The room's link.
 */
export async function enterPlacement(
  creator: Player,
  joiner: Player,
  timeoutAction: TimeoutAction = DEFAULT_RULES.timeoutAction,
): Promise<string> {
  const roomUrl = await createRoom(creator);
  await joinRoom(joiner, roomUrl);
  if (timeoutAction !== DEFAULT_RULES.timeoutAction) {
    const name = RULES_TEXT.timeoutActions[timeoutAction];
    await creator.page.getByRole('radio', { name }).click();
    await expect(joiner.page.getByRole('radio', { name })).toBeChecked();
  }
  await agreeOnRules([creator, joiner]);
  return roomUrl;
}

/**
 * Places a random fleet and confirms it; once both fleets are confirmed, the start countdown runs (`endStartCountdown`).
 * @param player A player in placement.
 */
export async function confirmRandomFleet(player: Player): Promise<void> {
  const { page } = player;
  await expect(mainHeading(page)).toHaveText(PLACEMENT_TEXT.heading);
  await page.getByRole('button', { name: PLACEMENT_TEXT.randomize }).click();
  // Disabled until the fleet is valid; `click` waits for it.
  await page.getByRole('button', { name: PLACEMENT_TEXT.confirm }).click();
}

/**
 * A legal fleet under the default rules, one ship every other row from column 1, so a journey knows where each ship
 * is: carrier A1–A5, battleship C1–C4, cruiser E1–E3, submarine G1–G3, destroyer I1–I2. Row J is all water.
 */
export const SPREAD_FLEET: readonly (readonly [ShipType, string])[] = [
  [SHIP_TYPES.CARRIER, 'A1'],
  [SHIP_TYPES.BATTLESHIP, 'C1'],
  [SHIP_TYPES.CRUISER, 'E1'],
  [SHIP_TYPES.SUBMARINE, 'G1'],
  [SHIP_TYPES.DESTROYER, 'I1'],
];

/**
 * Places a known fleet ship by ship, through the dock and the board as a player would, and confirms it.
 * @param player A player in placement.
 * @param fleet Each ship and its start, placed horizontally.
 */
export async function placeFleet(player: Player, fleet: readonly (readonly [ShipType, string])[]): Promise<void> {
  const { page } = player;
  await expect(mainHeading(page)).toHaveText(PLACEMENT_TEXT.heading);
  const dock = page.getByRole('list', { name: PLACEMENT_TEXT.dockLabel });
  const myFleet = board(page, PLACEMENT_TEXT.boardLabel);
  for (const [type, start] of fleet) {
    const name = PLACEMENT_TEXT.shipNames[type];
    await dock.getByRole('button', { name: new RegExp(`^${name}\\b`) }).click();
    await cell(myFleet, start).click();
    await expect(
      page.getByText(PLACEMENT_TEXT.placedAt(name, start, PLACEMENT_TEXT.orientations[ORIENTATIONS.HORIZONTAL])),
    ).toBeVisible();
  }
  await page.getByRole('button', { name: PLACEMENT_TEXT.confirm }).click();
  await expect(page.getByRole('button', { name: PLACEMENT_TEXT.unlock })).toBeVisible();
}

/**
 * Waits until both players see the start countdown, then skips the server clock past it, so the battle starts without
 * waiting `START_COUNTDOWN_MS` in real time (ADR-0090).
 * @param players The two players, both fleets confirmed.
 * @param skipServerClock The journey's `skipServerClock` fixture.
 */
export async function endStartCountdown(
  players: readonly [Player, Player],
  skipServerClock: JourneyFixtures['skipServerClock'],
): Promise<void> {
  for (const { page } of players) {
    await expect(page.getByText(STARTS_IN)).toBeVisible();
  }
  await skipServerClock(START_COUNTDOWN_MS);
}

/**
 * Creates a room, joins it, agrees on the rules, confirms two random fleets and skips the start countdown: the shortest
 * way into the battle.
 * @param creator The player who creates the room and sits in `P1`.
 * @param joiner The player who joins it.
 * @param skipServerClock The journey's `skipServerClock` fixture.
 * @param timeoutAction What a turn that runs out of time does; the default rules' by default.
 * @returns The room's link.
 */
export async function startBattle(
  creator: Player,
  joiner: Player,
  skipServerClock: JourneyFixtures['skipServerClock'],
  timeoutAction: TimeoutAction = DEFAULT_RULES.timeoutAction,
): Promise<string> {
  const roomUrl = await enterPlacement(creator, joiner, timeoutAction);
  await confirmRandomFleet(creator);
  await confirmRandomFleet(joiner);
  await endStartCountdown([creator, joiner], skipServerClock);
  for (const player of [creator, joiner]) {
    await expect(mainHeading(player.page)).toHaveText(turnHeadings(player === creator ? joiner : creator));
  }
  return roomUrl;
}

/**
 * Who fires first: the player whose heading says it is their turn.
 * @param players The two players, both in the battle.
 * @returns The player who has the turn.
 */
export async function firstShooter(players: readonly [Player, Player]): Promise<Player> {
  let shooter: Player | undefined;
  await expect
    .poll(async () => {
      for (const player of players) {
        if ((await mainHeading(player.page).textContent()) === BATTLE_TEXT.myTurn) {
          shooter = player;
        }
      }
      return shooter?.nickname;
    }, 'one of the players has the first turn')
    .toBeDefined();
  if (shooter === undefined) {
    throw new Error('no shooter');
  }
  return shooter;
}

/**
 * Waits for the dice animation's end on both pages, skipping the server clock to it, so the first turn's timer runs
 * (ADR-0093): each page shows the turn's time.
 * @param players The two players, both in the battle.
 * @param skipServerClock The journey's `skipServerClock` fixture.
 */
export async function startTurnTimer(
  players: readonly [Player, Player],
  skipServerClock: JourneyFixtures['skipServerClock'],
): Promise<void> {
  await skipServerClock(DICE_ANIMATION_MS);
  for (const { page } of players) {
    await expect(turnTimer(page)).toBeVisible();
  }
}

/**
 * The turn's time left, while the snapshot carries one.
 * @param page The player's page.
 * @returns The `timer` reading "Time left: m:ss".
 */
export function turnTimer(page: Page): Locator {
  const pattern = new RegExp(`^${escape(BATTLE_TEXT.timeLeft('@')).replace('@', '\\d+:\\d{2}')}$`);
  return page.getByRole('timer').filter({ hasText: pattern });
}

/**
 * The placement deadline.
 * @param page The player's page.
 * @returns The `timer` reading "Time left: m:ss".
 */
export function placementTimer(page: Page): Locator {
  const pattern = new RegExp(`^${escape(PLACEMENT_TEXT.timeLeft('@')).replace('@', '\\d+:\\d{2}')}$`);
  return page.getByRole('timer').filter({ hasText: pattern });
}

/**
 * Reads the seconds a countdown shows.
 * @param timer A `timer` reading "Time left: m:ss".
 * @returns The whole seconds it shows.
 */
export async function timerSeconds(timer: Locator): Promise<number> {
  const [, minutes = '0', seconds = '0'] = /(\d+):(\d{2})/.exec((await timer.textContent()) ?? '') ?? [];
  return Number(minutes) * 60 + Number(seconds);
}

/**
 * The last words of the dice animation, whoever starts: "You rolled 5, Grace rolled 3: you start." or "…: Grace
 * starts." (ADR-0107).
 * @param opponent The player's opponent.
 * @returns A pattern matching both.
 */
function diceResult(opponent: Player): RegExp {
  const variants = [true, false].map((isMine) =>
    escape(BATTLE_TEXT.diceResult(1, 2, opponent.nickname, isMine))
      .replace('1', '\\d')
      .replace('2', '\\d'),
  );
  return new RegExp(`^(${variants.join('|')})$`);
}

/**
 * Starts recording the dice result on a player's page, before the dice roll. The page shows the result only from the
 * last round's settle to the animation's end, between 0.5 s and 1.5 s long, timed on the page's own clock, which
 * `skipServerClock` does not reach: a locator that polls the page can miss it under load. A `MutationObserver` sees the
 * text the moment it is attached, wherever the test is in its polling. The page must not reload before the result is
 * read.
 * @param player The player whose page is watched, in the battle or about to enter it.
 * @param opponent The player's opponent.
 * @returns A function that waits for the result to have shown, and returns its text: "You rolled 5, Grace rolled 3:
 * you start." or "…: Grace starts."
 */
export async function watchDiceResult(player: Player, opponent: Player): Promise<() => Promise<string>> {
  const seen = await player.page.evaluateHandle((source) => {
    const result: { text: string | null } = { text: null };
    const pattern = new RegExp(source);
    const look = (): void => {
      if (result.text !== null) {
        return;
      }
      for (const element of document.querySelectorAll('main *')) {
        const text = element.textContent;
        // A leaf, as `getByText` matches it, and drawn: what a player could read.
        if (element.childElementCount === 0 && pattern.test(text) && element.checkVisibility()) {
          result.text = text;
          return;
        }
      }
    };
    new MutationObserver(look).observe(document.body, { childList: true, characterData: true, subtree: true });
    look();
    return result;
  }, diceResult(opponent).source);
  return async () => {
    await expect
      .poll(() => seen.evaluate((result) => result.text), { message: `${player.nickname} sees the dice result` })
      .not.toBeNull();
    return (await seen.evaluate((result) => result.text)) ?? '';
  };
}

/**
 * Fires one shot, aiming through Enemy waters as a player would, and waits for the server's answer.
 * @param shooter The player whose turn it is.
 * @param target The cell to fire at, e.g. `B7`.
 */
export async function fire(shooter: Player, target: string): Promise<void> {
  const { page } = shooter;
  const enemyWaters = board(page, BATTLE_TEXT.enemyWaters);
  // Inactive (`aria-disabled`) outside the player's turn; `click` waits for it.
  await cell(enemyWaters, target).click();
  await expect(page.getByText(BATTLE_TEXT.aimingAt(target))).toBeVisible();
  await page.getByRole('button', { name: BATTLE_TEXT.fire, exact: true }).click();
  // The aimed cell is already named `B7, target` (the overlay of the draft), so only the outcome the `STATE` brings tells
  // that the shot landed: `B7, miss`, `B7, hit` or `B7, sunk`. Returning earlier hands the next step a page that has not
  // yet had that `STATE`, still showing the shooter's turn.
  await expect(cell(enemyWaters, target)).toHaveAccessibleName(
    new RegExp(`^${target}, (${SHOT_OUTCOME_WORDS.join('|')})`),
  );
}

/**
 * The headings a player sees while the battle runs.
 * @param opponent The player's opponent.
 * @returns A pattern matching both turns: "Your turn" and "<opponent>'s turn".
 */
export function turnHeadings(opponent: Player): RegExp {
  return new RegExp(`^(${escape(BATTLE_TEXT.myTurn)}|${escape(BATTLE_TEXT.opponentTurn(opponent.nickname))})$`);
}

/**
 * Escapes a text for use inside a regular expression.
 * @param text Any text, e.g. a nickname or a sentence.
 * @returns The text with every special character escaped.
 */
export function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The result a game-over sentence needs for a match that did not end on the time limit, where the hits are not worded.
 * @param hasWon Whether the player reading it won.
 * @returns The result, with no draw and no hits.
 */
export function wonOrLost(hasWon: boolean): MatchResult {
  return { hasWon, isDraw: false, myHits: 0, opponentHits: 0 };
}

/** The room timings a closed room's sentence is worded with, as the room page passes them (ADR-0142). */
export const CLOSED_ROOM_TIMES: ClosedRoomTimes = {
  waitingMinutes: wholeMinutes(WAITING_TTL_MS),
  gameOverMinutes: wholeMinutes(GAME_OVER_TTL_MS),
  negotiationMinutes: wholeMinutes(NEGOTIATION_TTL_MS),
  maxRoomAgeHours: wholeHours(MAX_ROOM_AGE_MS),
};
