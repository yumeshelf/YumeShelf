import {
  LOCATION_DISPLAY_MODES,
  annotateGamesForDisplay as annotateLibraryGamesForDisplay,
  buildDuplicateChipLabel,
  buildDuplicateSignature as buildLibraryDuplicateSignature,
  buildPathSubtitle as buildLibraryPathSubtitle,
  type LocationDisplayMode,
  type PlatformInput,
} from '@yumeshelf/library/identity';
import type { GameEntry, LibraryPathsInput } from './types/game';

export {
  LOCATION_DISPLAY_MODES,
  buildDuplicateChipLabel,
  type LocationDisplayMode,
};

export function buildDuplicateSignature(game: Partial<GameEntry>): string | null {
  return buildLibraryDuplicateSignature(game);
}

export function annotateGamesForDisplay(
  games: GameEntry[],
  libraryPathsInput: LibraryPathsInput = '',
  locationDisplayMode: LocationDisplayMode = LOCATION_DISPLAY_MODES.PARENT,
  targetPlatform?: PlatformInput
): GameEntry[] {
  return annotateLibraryGamesForDisplay(
    games,
    libraryPathsInput,
    locationDisplayMode,
    targetPlatform
  );
}

export function buildPathSubtitle(game: GameEntry): string {
  return buildLibraryPathSubtitle(game);
}
