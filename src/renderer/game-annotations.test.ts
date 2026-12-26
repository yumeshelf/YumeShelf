import { describe, it, expect } from 'vitest';
import {
  LOCATION_DISPLAY_MODES,
  annotateGamesForDisplay,
  buildDuplicateChipLabel,
  buildDuplicateSignature,
  buildPathSubtitle,
} from './game-annotations';
import type { GameEntry } from './types/game';

describe('game-annotations', () => {
  it('buildDuplicateChipLabel formats duplicate counts > 1', () => {
    expect(buildDuplicateChipLabel(undefined)).toBeNull();
    expect(buildDuplicateChipLabel(0)).toBeNull();
    expect(buildDuplicateChipLabel(1)).toBeNull();
    expect(buildDuplicateChipLabel(2)).toBe('2x');
    expect(buildDuplicateChipLabel(4)).toBe('4x');
  });

  it('buildPathSubtitle returns relativePathDisplay or empty string', () => {
    expect(buildPathSubtitle({ gameKey: 'g1', name: 'G1', relativePathDisplay: 'Games/G1' })).toBe('Games/G1');
    expect(buildPathSubtitle({ gameKey: 'g2', name: 'G2' })).toBe('');
  });

  it('buildDuplicateSignature extracts RJ/numeric IDs or normalized name+exe', () => {
    expect(buildDuplicateSignature({ name: 'Game [RJ123456]', exePath: 'game.exe' })).toBe('id:RJ123456');
    expect(buildDuplicateSignature({ name: 'My Cool Game v1.2', exePath: 'C:\\Games\\CoolGame.exe' })).toBe(
      'name:my cool game|exe:coolgame'
    );
    expect(buildDuplicateSignature({ name: 'ab', exePath: 'a.exe' })).toBeNull();
  });

  it('annotateGamesForDisplay computes parent and full location labels', () => {
    const games: GameEntry[] = [
      {
        gameKey: 'Action/MyGame',
        name: 'MyGame',
        folderPath: 'D:\\Games\\Action\\MyGame',
        relativePath: 'Action/MyGame',
      },
    ];

    const parentAnnotated = annotateGamesForDisplay(games, 'D:\\Games', LOCATION_DISPLAY_MODES.PARENT);
    expect(parentAnnotated[0].relativePathDisplay).toBe('/Games/Action');
    expect(parentAnnotated[0].fullLocationLabel).toBe('Games/Action/MyGame');

    const fullAnnotated = annotateGamesForDisplay(games, ['D:\\Games'], LOCATION_DISPLAY_MODES.FULL);
    expect(fullAnnotated[0].relativePathDisplay).toBe('/Games/Action/MyGame');
  });

  it('delegates VJ/BJ/RE codes, CJK titles, and Linux case-sensitive annotations to @yumeshelf/library/identity', () => {
    expect(buildDuplicateSignature({ name: 'RY-RJ01415588_V1.0.11_EN', exePath: 'game.exe' })).toBe(
      'id:RJ01415588'
    );
    expect(buildDuplicateSignature({ name: 'Game [VJ012345]', exePath: 'game.exe' })).toBe(
      'id:VJ012345'
    );
    expect(buildDuplicateSignature({ name: 'Game [BJ012345]', exePath: 'game.exe' })).toBe(
      'id:BJ012345'
    );
    expect(buildDuplicateSignature({ name: 'Game [RE012345]', exePath: 'game.exe' })).toBe(
      'id:RE012345'
    );
    expect(buildDuplicateSignature({ name: '魔法', exePath: 'ゲーム.exe' })).toBe(
      'name:魔法|exe:ゲーム'
    );

    const linuxAnnotated = annotateGamesForDisplay(
      [
        {
          gameKey: 'Upper',
          name: 'Upper',
          folderPath: '/Games/Upper',
          relativePath: 'Upper',
        },
        {
          gameKey: 'Lower',
          name: 'Lower',
          folderPath: '/games/Lower',
          relativePath: 'Lower',
        },
      ],
      ['/Games', '/games'],
      LOCATION_DISPLAY_MODES.FULL,
      'linux'
    );
    expect(linuxAnnotated[0].fullLocationLabel).toBe('Games/Upper');
    expect(linuxAnnotated[1].fullLocationLabel).toBe('games/Lower');
  });
});
