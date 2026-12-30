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
    expect(parentAnnotated[0].relativePathFullDisplay).toBe('/Games/Action/MyGame');
    expect(parentAnnotated[0].parentLocationLabel).toBe('Games/Action');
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

  it('annotateGamesForDisplay resolves each game to its own owning library root across multiple libraries', () => {
    const libraryConfig = {
      libraryPaths: ['D:\\Games\\H Games', 'D:\\Games\\Wuthering Waves Game'],
      libraryPath: 'D:\\Games\\H Games',
    };
    const games: GameEntry[] = [
      {
        gameKey: 'Action/Game1',
        folderPath: 'D:\\Games\\H Games\\Action\\Game1',
        relativePath: 'Action/Game1',
        name: 'Game 1',
      },
      {
        gameKey: 'Wuthering Waves',
        folderPath: 'D:\\Games\\Wuthering Waves Game\\Wuthering Waves',
        relativePath: 'Wuthering Waves',
        name: 'launcher',
      },
    ];

    const annotated = annotateGamesForDisplay(games, libraryConfig, LOCATION_DISPLAY_MODES.PARENT);
    expect(annotated[0].relativePathDisplay).toBe('/H Games/Action');
    expect(annotated[0].relativePathFullDisplay).toBe('/H Games/Action/Game1');
    expect(annotated[1].relativePathDisplay).toBe('/Wuthering Waves Game');
    expect(annotated[1].relativePathFullDisplay).toBe('/Wuthering Waves Game/Wuthering Waves');
  });

  it.each([
    {
      label: 'avoids sibling prefix false collision (Lib vs Lib2)',
      libraryConfig: { libraryPaths: ['D:\\Games\\Lib', 'D:\\Games\\Lib2'] },
      game: {
        gameKey: 'GameInLib2',
        folderPath: 'D:\\Games\\Lib2\\GameInLib2',
        relativePath: 'GameInLib2',
        name: 'Lib2 Game',
      },
      expectedDisplay: '/Lib2',
      expectedFull: '/Lib2/GameInLib2',
    },
    {
      label: 'matches nested library roots using longest prefix',
      libraryConfig: { libraryPaths: ['D:\\Games', 'D:\\Games\\SubFolder\\SpecialLib'] },
      game: {
        gameKey: 'SpecialGame',
        folderPath: 'D:\\Games\\SubFolder\\SpecialLib\\MyGame',
        relativePath: 'MyGame',
        name: 'Special Game',
      },
      expectedDisplay: '/SpecialLib',
      expectedFull: '/SpecialLib/MyGame',
    },
    {
      label: 'deduplicates root segment when relativePath equals root folder name',
      libraryConfig: ['D:\\Games\\Wuthering Waves Game'],
      game: {
        gameKey: 'Wuthering Waves Game',
        folderPath: 'D:\\Games\\Wuthering Waves Game',
        relativePath: 'Wuthering Waves Game',
        name: 'Wuthering Waves',
      },
      expectedDisplay: '/Wuthering Waves Game',
      expectedFull: '/Wuthering Waves Game',
    },
    {
      label: 'matches case-insensitively while preserving configured root casing',
      libraryConfig: ['D:\\Games\\MyLibrary'],
      game: {
        gameKey: 'Sub/Game',
        folderPath: 'd:\\games\\mylibrary\\sub\\game',
        relativePath: 'sub/game',
        name: 'Case Test Game',
      },
      expectedDisplay: '/MyLibrary/sub',
      expectedFull: '/MyLibrary/sub/game',
    },
  ])('annotateGamesForDisplay $label', ({ libraryConfig, game, expectedDisplay, expectedFull }) => {
    const annotated = annotateGamesForDisplay([game], libraryConfig, LOCATION_DISPLAY_MODES.PARENT);
    expect(annotated[0].relativePathDisplay).toBe(expectedDisplay);
    expect(annotated[0].relativePathFullDisplay).toBe(expectedFull);
  });

  it('annotateGamesForDisplay handles null/undefined inputs and propagates annotations to instances', () => {
    expect(annotateGamesForDisplay(null as unknown as GameEntry[])).toEqual([]);
    expect(annotateGamesForDisplay(undefined as unknown as GameEntry[])).toEqual([]);

    const games = [
      null,
      {
        gameKey: 'PrimaryGame',
        folderPath: 'D:\\Games\\LibA\\Sub\\GameA',
        relativePath: 'Sub/GameA',
        name: 'Primary Game',
        primaryInstance: {
          folderPath: 'D:\\Games\\LibA\\Sub\\GameA',
          relativePath: 'Sub/GameA',
        },
        instances: [
          {
            folderPath: 'D:\\Games\\LibB\\Sub\\GameB',
            relativePath: 'Sub/GameB',
          },
        ],
      },
    ] as unknown as GameEntry[];

    const annotated = annotateGamesForDisplay(
      games,
      ['D:\\Games\\LibA', 'D:\\Games\\LibB'],
      LOCATION_DISPLAY_MODES.PARENT
    );

    expect(annotated[0]).toBeNull();
    expect(annotated[1].relativePathDisplay).toBe('/LibA/Sub');
    expect(annotated[1].primaryInstance?.relativePathDisplay).toBe('/LibA/Sub');
    expect(annotated[1].instances?.[0]?.relativePathDisplay).toBe('/LibB/Sub');
  });
});
