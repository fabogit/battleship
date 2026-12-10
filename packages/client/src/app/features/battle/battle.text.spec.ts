import { GAME_OVER_REASONS } from '@battleship/core';
import { describe, expect, it } from 'vitest';

import { matchResult } from '../../../testing/fake-game-socket';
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
    expect(BATTLE_TEXT.reasons[reason]('Grace', matchResult({ hasWon }))).toBe(sentence);
  });

  // The winner's hits come first, as in "12 against 9": the receiver's own when they won, the opponent's when they lost.
  it.each([
    [{ hasWon: true, myHits: 12, opponentHits: 9 }, "Time ran out, and you had more hits: 12 against Grace's 9."],
    [{ hasWon: false, myHits: 9, opponentHits: 12 }, 'Time ran out, and Grace had more hits: 12 against your 9.'],
    [{ hasWon: false, isDraw: true, myHits: 9, opponentHits: 9 }, 'Time ran out with 9 hits each.'],
    [{ hasWon: false, isDraw: true, myHits: 1, opponentHits: 1 }, 'Time ran out with 1 hit each.'],
  ] as const)('says TIME_LIMIT with the hits of both players for %o: "%s"', (result, sentence) => {
    expect(BATTLE_TEXT.reasons[GAME_OVER_REASONS.TIME_LIMIT]('Grace', matchResult(result))).toBe(sentence);
  });

  it('words the match-ending warning in whole minutes, singular at one', () => {
    expect(BATTLE_TEXT.matchEnding(7)).toBe('The match ends in 7 minutes: the player with more hits then wins.');
    expect(BATTLE_TEXT.matchEnding(1)).toBe('The match ends in 1 minute: the player with more hits then wins.');
    expect(BATTLE_TEXT.matchEndingLastMinute).toBe(
      'The match ends in less than a minute: the player with more hits then wins.',
    );
  });
});
