import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  InMemoryAddonFileSystem,
  applyDirectorySwap,
  isAddonError,
  revertOrRecoverDirectorySwap,
  type ActiveDirectorySwapRecord,
  type AddonLogger,
} from '../dist/index.js';

describe('directory-swap (O(1) swap, revert, and 4-state recovery)', () => {
  it('applies swap after calling onBeforeRename and reverts completed state (Case 1)', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game/www/data', { recursive: true });
    await fs.writeFile('/game/www/data/Actors.json', 'vanilla');
    await fs.mkdir('/game/www/data.item-en', { recursive: true });
    await fs.writeFile('/game/www/data.item-en/Actors.json', 'translated-en');

    const events: string[] = [];
    const origRename = fs.rename.bind(fs);
    fs.rename = async (a, b) => {
      events.push(`rename:${a}->${b}`);
      return origRename(a, b);
    };

    const record = await applyDirectorySwap(
      fs,
      '/game',
      {
        itemId: 'en',
        itemCategoryId: 'translations',
        itemRelPath: 'www/data.item-en',
        targetRelPath: 'www/data',
        backupSuffix: '.yumeshelf-orig',
      },
      async (rec) => {
        events.push(`beforeRename:${rec.activeItemId}`);
      }
    );

    assert.deepEqual(events, [
      'beforeRename:en',
      'rename:/game/www/data->/game/www/data.yumeshelf-orig',
      'rename:/game/www/data.item-en->/game/www/data',
    ]);
    assert.equal(await fs.readFile('/game/www/data/Actors.json', 'utf8'), 'translated-en');
    assert.equal(await fs.readFile('/game/www/data.yumeshelf-orig/Actors.json', 'utf8'), 'vanilla');
    assert.equal(await fs.exists('/game/www/data.item-en'), false);

    // Case 1 recovery/revert
    await revertOrRecoverDirectorySwap(fs, '/game', record);
    assert.equal(await fs.readFile('/game/www/data/Actors.json', 'utf8'), 'vanilla');
    assert.equal(await fs.readFile('/game/www/data.item-en/Actors.json', 'utf8'), 'translated-en');
    assert.equal(await fs.exists('/game/www/data.yumeshelf-orig'), false);
  });

  it('recovers Case 2 (mid-swap crash with missing target) and Case 3 (pre-swap no-op)', async () => {
    const swap: ActiveDirectorySwapRecord = {
      targetRelPath: 'www/data',
      origBackupRelPath: 'www/data.yumeshelf-orig',
      activeItemRelPath: 'www/data.item-en',
      activeItemId: 'en',
      itemCategoryId: 'translations',
    };

    // Case 2: origBackup + activeItem exist, target missing
    const fs2 = new InMemoryAddonFileSystem();
    await fs2.mkdir('/game/www/data.yumeshelf-orig', { recursive: true });
    await fs2.writeFile('/game/www/data.yumeshelf-orig/a.json', 'orig');
    await fs2.mkdir('/game/www/data.item-en', { recursive: true });
    await fs2.writeFile('/game/www/data.item-en/a.json', 'en');
    await revertOrRecoverDirectorySwap(fs2, '/game', swap);
    assert.equal(await fs2.readFile('/game/www/data/a.json', 'utf8'), 'orig');
    assert.equal(await fs2.readFile('/game/www/data.item-en/a.json', 'utf8'), 'en');
    assert.equal(await fs2.exists('/game/www/data.yumeshelf-orig'), false);

    // Case 3: origBackup missing, target exists -> no-op
    const fs3 = new InMemoryAddonFileSystem();
    await fs3.mkdir('/game/www/data', { recursive: true });
    await fs3.writeFile('/game/www/data/a.json', 'orig');
    await revertOrRecoverDirectorySwap(fs3, '/game', swap);
    assert.equal(await fs3.readFile('/game/www/data/a.json', 'utf8'), 'orig');
  });

  it('throws SWAP_STATE_CORRUPT with structured states and no full paths on Case 4 and non-directory entries', async () => {
    const swap: ActiveDirectorySwapRecord = {
      targetRelPath: 'data',
      origBackupRelPath: 'data.yumeshelf-orig',
      activeItemRelPath: 'data.item-en',
      activeItemId: 'en',
      itemCategoryId: 'translations',
    };

    // Case 4a: all three exist
    const fsAll = new InMemoryAddonFileSystem();
    await fsAll.mkdir('/secret-game/data', { recursive: true });
    await fsAll.mkdir('/secret-game/data.yumeshelf-orig', { recursive: true });
    await fsAll.mkdir('/secret-game/data.item-en', { recursive: true });
    await assert.rejects(
      () => revertOrRecoverDirectorySwap(fsAll, '/secret-game', swap),
      (err: unknown) => {
        if (!isAddonError(err) || err.code !== 'SWAP_STATE_CORRUPT') return false;
        assert.equal(err.details?.origBackup, 'dir');
        assert.equal(err.details?.target, 'dir');
        assert.equal(err.details?.activeItem, 'dir');
        assert.equal(JSON.stringify(err.details).includes('/secret-game'), false);
        return true;
      }
    );

    // Case 4b: regular file at target
    const fsFile = new InMemoryAddonFileSystem();
    await fsFile.mkdir('/secret-game', { recursive: true });
    await fsFile.writeFile('/secret-game/data', 'not-a-dir');
    await assert.rejects(
      () => revertOrRecoverDirectorySwap(fsFile, '/secret-game', swap),
      (err: unknown) => isAddonError(err) && err.code === 'SWAP_STATE_CORRUPT' && err.details?.target === 'file'
    );

    // Symlink / dangling symlink throws PATH_CONTAINMENT_VIOLATION
    const fsSym = new InMemoryAddonFileSystem();
    await fsSym.mkdir('/secret-game/data', { recursive: true });
    fsSym.addSymlink('/secret-game/data.yumeshelf-orig', '/secret-game/missing-target');
    await assert.rejects(
      () => revertOrRecoverDirectorySwap(fsSym, '/secret-game', swap),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
  });

  it('rolls back partial rename and preserves both errors on double-fault rollback failure', async () => {
    // Partial rename rollback succeeds -> original error rethrown
    const fs1 = new InMemoryAddonFileSystem();
    await fs1.mkdir('/game/data', { recursive: true });
    await fs1.writeFile('/game/data/a.json', 'vanilla');
    await fs1.mkdir('/game/data.item-en', { recursive: true });
    await fs1.writeFile('/game/data.item-en/a.json', 'en');

    const origRename1 = fs1.rename.bind(fs1);
    let call1 = 0;
    fs1.rename = async (a, b) => {
      call1++;
      if (call1 === 2) {
        throw new Error('second-rename-boom');
      }
      return origRename1(a, b);
    };

    await assert.rejects(
      () =>
        applyDirectorySwap(
          fs1,
          '/game',
          { itemId: 'en', itemCategoryId: 'tr', itemRelPath: 'data.item-en', targetRelPath: 'data', backupSuffix: '.yumeshelf-orig' },
          async () => {}
        ),
      /second-rename-boom/
    );
    assert.equal(await fs1.readFile('/game/data/a.json', 'utf8'), 'vanilla');
    assert.equal(await fs1.exists('/game/data.yumeshelf-orig'), false);

    // Double-fault: compensating rollback also fails -> SWAP_STATE_CORRUPT with cause + logged redacted error
    const fs2 = new InMemoryAddonFileSystem();
    await fs2.mkdir('/private/my-game/data', { recursive: true });
    await fs2.mkdir('/private/my-game/data.item-en', { recursive: true });

    const origRename2 = fs2.rename.bind(fs2);
    let call2 = 0;
    fs2.rename = async (a, b) => {
      call2++;
      if (call2 === 2) throw new Error('swap-fail');
      if (call2 === 3) throw new Error('rollback-fail /private/my-game/data');
      return origRename2(a, b);
    };

    const logs: Array<{ msg: string; meta?: Readonly<Record<string, unknown>> }> = [];
    const logger: AddonLogger = {
      error(msg, meta) {
        logs.push({ msg, meta });
      },
    };

    await assert.rejects(
      () =>
        applyDirectorySwap(
          fs2,
          '/private/my-game',
          { itemId: 'en', itemCategoryId: 'tr', itemRelPath: 'data.item-en', targetRelPath: 'data', backupSuffix: '.yumeshelf-orig' },
          async () => {},
          logger
        ),
      (err: unknown) => {
        if (!isAddonError(err) || err.code !== 'SWAP_STATE_CORRUPT') return false;
        assert.equal((err.cause as Error)?.message, 'swap-fail');
        assert.equal(String(err.details?.rollbackError).includes('/private/my-game'), false);
        return true;
      }
    );
    assert.equal(logs.length, 1);
    assert.equal(logs[0].meta?.operation, 'directorySwap.applyRollbackFailed');
    assert.equal(JSON.stringify(logs[0].meta).includes('/private/my-game'), false);
  });

  it('rejects in-root ancestor symlinks and dangling origBackupPath before calling onBeforeRename', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game/SaveData', { recursive: true });
    await fs.mkdir('/game/SaveData/en', { recursive: true });
    await fs.mkdir('/game/data', { recursive: true });
    fs.addSymlink('/game/mods/link', '/game/SaveData');

    let beforeRenameCalled = false;
    await assert.rejects(
      () =>
        applyDirectorySwap(
          fs,
          '/game',
          {
            itemId: 'en',
            itemCategoryId: 'tr',
            itemRelPath: 'mods/link/en',
            targetRelPath: 'data',
            backupSuffix: '.yumeshelf-orig',
          },
          async () => {
            beforeRenameCalled = true;
          }
        ),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
    assert.equal(beforeRenameCalled, false);

    // Dangling symlink at origBackupPath
    const fsDangling = new InMemoryAddonFileSystem();
    await fsDangling.mkdir('/game/data', { recursive: true });
    await fsDangling.mkdir('/game/data.item-en', { recursive: true });
    fsDangling.addSymlink('/game/data.yumeshelf-orig', '/game/nonexistent');
    await assert.rejects(
      () =>
        applyDirectorySwap(
          fsDangling,
          '/game',
          {
            itemId: 'en',
            itemCategoryId: 'tr',
            itemRelPath: 'data.item-en',
            targetRelPath: 'data',
            backupSuffix: '.yumeshelf-orig',
          },
          async () => {
            beforeRenameCalled = true;
          }
        ),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
    assert.equal(beforeRenameCalled, false);
  });

  it('fails closed on non-ENOENT lstat errors during revertOrRecoverDirectorySwap', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game/data', { recursive: true });
    const origLstat = fs.lstat.bind(fs);
    fs.lstat = async (p) => {
      if (p.endsWith('data.yumeshelf-orig')) {
        const err = new Error('permission denied') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      return origLstat(p);
    };

    await assert.rejects(
      () =>
        revertOrRecoverDirectorySwap(fs, '/game', {
          targetRelPath: 'data',
          origBackupRelPath: 'data.yumeshelf-orig',
          activeItemRelPath: 'data.item-en',
          activeItemId: 'en',
          itemCategoryId: 'tr',
        }),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
  });
});
