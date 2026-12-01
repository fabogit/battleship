import { GAME_OVER_REASONS } from '@battleship/core';
import { describe, expect, it } from 'vitest';

import { BATTLE_TEXT } from './battle.text';

// The one place where the specs spell the words out instead of reading them from the text table: the reasons decide
// who won or surrendered, and a table read through itself cannot tell the two sides apart (#55).
describe('the game-over reasons', () => {
  it.each([
    [GAME_OVER_REASONS.FLEET_DESTROYED, true, "You sank Grace's whole fleet."],
    [GAME_OVER_REASONS.FLEET_DESTROYED, false, 'Grace sank your whole fleet.'],
    [GAME_OVER_REASONS.SURRENDER, true, 'Grace surrendered.'],
    [GAME_OVER_REASONS.SURRENDER, false, 'You surrendered.'],
    [GAME_OVER_REASONS.AFK_FORFEIT, true, 'Grace let too many turns run out.'],
    [GAME_OVER_REASONS.AFK_FORFEIT, false, 'You let too many turns run out.'],
    [GAME_OVER_REASONS.DISCONNECT_FORFEIT, true, 'Grace did not come back in time.'],
    [GAME_OVER_REASONS.DISCONNECT_FORFEIT, false, 'You were away for too long.'],
    [GAME_OVER_REASONS.ABANDONED, true, 'Both players let too many turns run out.'],
    [GAME_OVER_REASONS.ABANDONED, false, 'Both players let too many turns run out.'],
  ] as const)('says %s for hasWon %s: "%s"', (reason, hasWon, sentence) => {
    expect(BATTLE_TEXT.reasons[reason]('Grace', hasWon)).toBe(sentence);
  });
});
