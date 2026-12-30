import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as zlib from 'node:zlib';
import {
  YumeEngine,
  SaveCodecError,
  WolfSavSaveCodec,
  RenpyPickleSaveCodec,
  LZString,
  safeJsonParse,
  sanitizeDeep,
  decodeSaveFile,
  encodeSaveFile,
  detectSaveStrategy,
} from '../dist/index.js';

describe('Headless Save Codecs & Sandboxing (@yumeshelf/engine)', () => {
  describe('SaveCodecError Domain Error Hierarchy', () => {
    it('instantiates typed SaveCodecError with specific codes', () => {
      const err1 = new SaveCodecError('Checksum failure', 'CHECKSUM_FAILED');
      assert.equal(err1.name, 'SaveCodecError');
      assert.equal(err1.code, 'CHECKSUM_FAILED');
      assert.ok(err1 instanceof Error);
      assert.ok(err1 instanceof SaveCodecError);

      const err2 = new SaveCodecError('Decompression error', 'DECOMPRESSION_FAILED');
      assert.equal(err2.code, 'DECOMPRESSION_FAILED');

      const err3 = new SaveCodecError('Parse syntax error', 'PARSE_FAILED');
      assert.equal(err3.code, 'PARSE_FAILED');

      const err4 = new SaveCodecError('Unsupported format', 'UNSUPPORTED_FORMAT');
      assert.equal(err4.code, 'UNSUPPORTED_FORMAT');
    });
  });

  describe('Prototype Pollution Defense', () => {
    it('strips __proto__, constructor, and prototype from parsed JSON objects', () => {
      const maliciousJson =
        '{"title":"Hero","__proto__":{"polluted":"yes"},"constructor":{"prototype":{"hacked":true}},"nested":{"prototype":"bad","score":100}}';

      const parsed = safeJsonParse(maliciousJson);
      assert.equal(parsed.title, 'Hero');
      assert.equal(parsed.nested.score, 100);
      assert.equal((parsed as any).__proto__?.polluted, undefined);
      assert.equal((parsed as any).constructor?.prototype?.hacked, undefined);
      assert.equal(parsed.nested.prototype, undefined);

      // Verify global Object.prototype was NOT polluted
      assert.equal(({} as any).polluted, undefined);
      assert.equal(({} as any).hacked, undefined);
    });

    it('safeJsonParse strips a single leading UTF-8 BOM and enforces boundary behavior', () => {
      const sanitizedBom = safeJsonParse('\uFEFF{"ok":true,"__proto__":{"polluted":true}}');
      assert.deepEqual(sanitizedBom, { ok: true });
      assert.equal((sanitizedBom as any).__proto__?.polluted, undefined);
      assert.equal(({} as any).polluted, undefined);

      assert.deepEqual(safeJsonParse('\uFEFF   {"ok":true}'), { ok: true });

      assert.throws(() => safeJsonParse('\uFEFF\uFEFF{}'), SyntaxError);
      assert.throws(() => safeJsonParse('\uFEFF{invalid'), SyntaxError);
      assert.throws(() => safeJsonParse(''), SyntaxError);
      assert.throws(() => safeJsonParse(' \uFEFF{}'), SyntaxError);

      assert.throws(() => safeJsonParse(undefined as unknown as string), SyntaxError);
      assert.equal(safeJsonParse(null as unknown as string), null);
    });

    it('sanitizeDeep recursively strips dangerous keys across nested structures and arrays', () => {
      const complexObject: any = {
        name: 'GameSave',
        items: [
          { id: 1, __proto__: { evil: true } },
          { id: 2, constructor: 'evil' },
        ],
        stats: {
          hp: 100,
          prototype: 'corrupt',
        },
      };

      const sanitized = sanitizeDeep(complexObject);
      assert.equal(sanitized.name, 'GameSave');
      assert.equal(sanitized.items[0].id, 1);
      assert.equal(sanitized.items[0].evil, undefined);
      assert.equal(sanitized.items[1].id, 2);
      assert.equal(sanitized.items[1].constructor, Object);
      assert.equal(sanitized.stats.hp, 100);
      assert.equal(sanitized.stats.prototype, undefined);
      assert.equal(({} as any).evil, undefined);
    });

    it('sanitizeDeep handles cyclic references, preserves sparse array holes, and visits in left-to-right DFS order', () => {
      // Cyclic graph
      const cyclic: any = { name: 'loop' };
      cyclic.self = cyclic;
      const sanitizedCyclic = sanitizeDeep(cyclic);
      assert.equal(sanitizedCyclic.name, 'loop');
      assert.equal(sanitizedCyclic.self, sanitizedCyclic);
      assert.notEqual(sanitizedCyclic, cyclic);

      // Sparse array holes
      // eslint-disable-next-line no-sparse-arrays
      const sparse = [1, , 3];
      const sanitizedSparse = sanitizeDeep(sparse);
      assert.equal(sanitizedSparse.length, 3);
      assert.equal(0 in sanitizedSparse, true);
      assert.equal(1 in sanitizedSparse, false);
      assert.equal(2 in sanitizedSparse, true);
      assert.equal(sanitizedSparse[2], 3);

      // Left-to-right depth-first order when earlier child getter mutates later sibling
      const order: string[] = [];
      const root: any = {
        first: {
          get trigger() {
            order.push('first.trigger');
            root.second = 'mutated';
            return 'ok';
          },
        },
        second: 'initial',
      };
      const sanitizedOrder = sanitizeDeep(root);
      assert.deepEqual(order, ['first.trigger']);
      assert.equal(sanitizedOrder.first.trigger, 'ok');
      assert.equal(sanitizedOrder.second, 'mutated');
    });
  });

  describe('Pure JSON Codec (pure-json)', () => {
    it('decodes and encodes pure JSON save files with roundtrip fidelity', async () => {
      const sampleData = {
        player: 'Alice',
        level: 42,
        gold: 9999,
        inventory: ['Potion', 'Elixir'],
      };

      const rawBuffer = Buffer.from(JSON.stringify(sampleData), 'utf8');

      // Decode
      const decoded = await YumeEngine.decodeSaveFile('pure-json', rawBuffer);
      assert.equal(decoded.player, 'Alice');
      assert.equal(decoded.level, 42);
      assert.equal(decoded.gold, 9999);
      assert.equal(decoded.$type, 'PureJsonSave');

      // Modify
      decoded.gold = 50000;

      // Encode
      const encodedBuffer = await YumeEngine.encodeSaveFile('pure-json', decoded);
      const reDecoded = JSON.parse(encodedBuffer.toString('utf8'));
      assert.equal(reDecoded.gold, 50000);
      assert.equal(reDecoded.player, 'Alice');
      assert.equal(reDecoded.$type, undefined); // Internal $type stripped on encode
    });

    it('throws typed SaveCodecError on corrupted JSON', async () => {
      const corruptBuffer = Buffer.from('{ player: "Alice", invalid_json }', 'utf8');

      await assert.rejects(
        async () => {
          await YumeEngine.decodeSaveFile('pure-json', corruptBuffer);
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          return true;
        }
      );
    });

    it('decodes UTF-8 BOM-prefixed pure JSON saves and encodes without re-emitting BOM', async () => {
      const bom = Buffer.from([0xef, 0xbb, 0xbf]);
      const sampleData = { cg: [1, 2], env: [{ lang: 'en-US' }], gold: 250 };
      const rawBuffer = Buffer.concat([bom, Buffer.from(JSON.stringify(sampleData), 'utf8')]);

      const decoded = await YumeEngine.decodeSaveFile('pure-json', rawBuffer);
      assert.equal(decoded.$type, 'PureJsonSave');
      assert.deepEqual(decoded.cg, [1, 2]);
      assert.deepEqual(decoded.env, [{ lang: 'en-US' }]);
      assert.equal(decoded.gold, 250);

      const encodedBuffer = await YumeEngine.encodeSaveFile('pure-json', decoded);
      assert.equal(
        encodedBuffer.length >= 3 &&
          encodedBuffer[0] === 0xef &&
          encodedBuffer[1] === 0xbb &&
          encodedBuffer[2] === 0xbf,
        false
      );
      const reDecoded = JSON.parse(encodedBuffer.toString('utf8'));
      assert.equal(reDecoded.$type, undefined);
      assert.equal(reDecoded.gold, 250);
    });
  });

  describe('Keyed JSON Codec (keyed-json)', () => {
    it('decodes and encodes reverse base64 key-wrapped JSON with 100% fidelity', async () => {
      const sample = { partyGold: 12345, character: 'Sora', flags: [true, false, true] };
      const secretKey = 'SpecialSecretKey99';

      // Manually construct keyed json
      const payload = secretKey + JSON.stringify(sample) + secretKey;
      const b64 = Buffer.from(payload, 'utf8').toString('base64');
      const reversed = b64.split('').reverse().join('');
      const rawBuffer = Buffer.from(reversed, 'utf8');

      // Decode
      const decoded = await YumeEngine.decodeSaveFile('keyed-json', rawBuffer, {
        gameKey: secretKey,
      });
      assert.equal(decoded.partyGold, 12345);
      assert.equal(decoded.character, 'Sora');
      assert.equal(decoded.$type, 'SimpleKeyedSave');

      // Modify and re-encode
      decoded.partyGold = 99999;
      const encodedBuffer = await YumeEngine.encodeSaveFile('keyed-json', decoded, {
        gameKey: secretKey,
      });

      // Decode again
      const reDecoded = await YumeEngine.decodeSaveFile('keyed-json', encodedBuffer, {
        gameKey: secretKey,
      });
      assert.equal(reDecoded.partyGold, 99999);
      assert.equal(reDecoded.character, 'Sora');
    });

    it('throws SaveCodecError when keyed payload is unparseable', async () => {
      const corruptBuffer = Buffer.from('NOT_VALID_BASE64_AT_ALL!!!', 'utf8');
      await assert.rejects(
        async () => {
          await YumeEngine.decodeSaveFile('keyed-json', corruptBuffer);
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          return true;
        }
      );
    });
  });


  describe('RPG Maker MV Codec (lz-string / .rpgsave)', () => {
    it('decodes and encodes LZString base64 compressed RPG Maker MV save data', async () => {
      const mvData = {
        actors: { _data: [{ name: 'Harold', level: 10, hp: 450 }] },
        party: { _gold: 1500, _steps: 320 },
        system: { _saveCount: 4, _versionId: 101 },
      };

      const compressedBase64 = LZString.compressToBase64(JSON.stringify(mvData));
      const rawBuffer = Buffer.from(compressedBase64, 'utf8');

      // Decode
      const decoded = await YumeEngine.decodeSaveFile('rpg-maker-mv', rawBuffer);
      assert.equal(decoded.party._gold, 1500);
      assert.equal(decoded.actors._data[0].name, 'Harold');

      // Modify and re-encode
      decoded.party._gold = 999999;
      const encodedBuffer = await YumeEngine.encodeSaveFile('rpg-maker-mv', decoded);

      // Re-decode
      const reDecoded = await YumeEngine.decodeSaveFile('rpg-maker-mv', encodedBuffer);
      assert.equal(reDecoded.party._gold, 999999);
    });

    it('throws SaveCodecError on empty RPG Maker MV save file', async () => {
      const emptyBuffer = Buffer.from('', 'utf8');
      await assert.rejects(
        async () => {
          await YumeEngine.decodeSaveFile('rpg-maker-mv', emptyBuffer);
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          return true;
        }
      );
    });
  });

  describe('RPG Maker MZ Codec (zlib / .rmmzsave)', () => {
    it('decodes and encodes zlib-compressed RPG Maker MZ saves', async () => {
      const mzData = {
        party: { _gold: 7777 },
        system: { _saveCount: 1 },
        variables: { _data: [0, 10, 20, 30] },
      };

      const jsonStr = JSON.stringify(mzData);
      const deflated = zlib.deflateSync(Buffer.from(jsonStr, 'utf8'));

      // Convert to MZ UTF-8 string format
      let str = '';
      for (const byte of deflated) {
        str += String.fromCodePoint(byte);
      }
      const rawBuffer = Buffer.from(str, 'utf8');

      // Decode
      const decoded = await YumeEngine.decodeSaveFile('rpg-maker-mz', rawBuffer);
      assert.equal(decoded.party._gold, 7777);
      assert.deepEqual(decoded.variables._data, [0, 10, 20, 30]);

      // Modify and re-encode
      decoded.party._gold = 88888;
      const encodedBuffer = await YumeEngine.encodeSaveFile('rpg-maker-mz', decoded);

      // Re-decode
      const reDecoded = await YumeEngine.decodeSaveFile('rpg-maker-mz', encodedBuffer);
      assert.equal(reDecoded.party._gold, 88888);
    });

    it('throws SaveCodecError on corrupt zlib stream', async () => {
      const corruptBuffer = Buffer.from([0x78, 0x9c, 0xff, 0xff, 0x00, 0x00]);
      await assert.rejects(
        async () => {
          await YumeEngine.decodeSaveFile('rpg-maker-mz', corruptBuffer);
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'DECOMPRESSION_FAILED');
          return true;
        }
      );
    });

    it('routes MZ zlib-encoded .rpgsave files (e.g. drill_global.rpgsave) to rpg-maker-mz without misclassifying MV LZ-String saves', async () => {
      const payload = { GVa: { global_switchTank: [null, true] } };
      // 1. Standard MZ pako-string UTF-8 encoding (level 1 -> 0x78 0x01; default level -> 0x78 0x9c -> 0x78 0xc2 0x9c)
      const mzLevel1Buf = await YumeEngine.encodeSaveFile('rpg-maker-mz', payload);
      const rawDeflateDefault = zlib.deflateSync(Buffer.from(JSON.stringify(payload), 'utf8'));
      let pakoDefaultStr = '';
      for (const byte of rawDeflateDefault) {
        pakoDefaultStr += String.fromCodePoint(byte);
      }
      const mzDefaultBuf = Buffer.from(pakoDefaultStr, 'utf8');

      assert.equal(detectSaveStrategy('drill_global.rpgsave', mzLevel1Buf), 'rpg-maker-mz');
      assert.equal(detectSaveStrategy('drill_global.rpgsave', mzDefaultBuf), 'rpg-maker-mz');
      assert.equal(detectSaveStrategy('drill_global.rpgsave', rawDeflateDefault), 'rpg-maker-mz');

      // 2. Authentic MV LZ-String Base64 .rpgsave (including strings starting with 'x' = 0x78) stay rpg-maker-mv
      const mvBuf = await YumeEngine.encodeSaveFile('rpg-maker-mv', { party: { _gold: 100 } });
      assert.equal(detectSaveStrategy('file1.rpgsave', mvBuf), 'rpg-maker-mv');
      assert.equal(detectSaveStrategy('file1.rpgsave', Buffer.from('xAbCdEf12345==', 'utf8')), 'rpg-maker-mv');
      assert.equal(detectSaveStrategy('file1.rpgsave'), 'rpg-maker-mv');
    });
  });

  describe('Wolf RPG Save Codec (wolf-sav)', () => {
    function encryptWolfPayload(payload: Buffer, seeds: [number, number, number]): Buffer {
      let sum = 0;
      for (const byte of payload) {
        sum = (sum + byte) & 0xff;
      }

      const header = Buffer.alloc(20);
      header[0] = seeds[0];
      header[2] = sum;
      header[3] = seeds[1];
      header[9] = seeds[2];

      const intervals = [1, 2, 5];
      const encrypted = Buffer.from(payload);
      for (let s = 0; s < seeds.length; s++) {
        const interval = intervals[s];
        let currentSeed = seeds[s];
        for (let i = 0; i < encrypted.length; i += interval) {
          currentSeed = Math.imul(currentSeed, 0x343fd) + 0x269ec3;
          currentSeed >>>= 0;
          const keystream = (currentSeed >>> 28) & 7;
          encrypted[i] ^= keystream;
        }
      }

      return Buffer.concat([header, encrypted]);
    }

    function createSyntheticWolfSave(variables: Record<string, number>): Buffer {
      // 1. Build decrypted payload with Tag 10 system variables block
      const sysVarCount = 50;
      const payload = Buffer.alloc(8 + sysVarCount * 4 + 10);

      // Title header
      payload.writeUInt8(1, 0);
      payload.writeUInt16LE(8, 1);
      payload.write('WolfGame', 3, 8, 'utf8');

      const sysVarOffset = 12;
      payload.writeInt32LE(10, sysVarOffset - 8); // Tag 10
      payload.writeInt32LE(sysVarCount, sysVarOffset - 4); // Count 50

      for (const [k, v] of Object.entries(variables)) {
        const idx = Number.parseInt(k.replace('sys_', ''), 10);
        if (!Number.isNaN(idx) && idx >= 0 && idx < sysVarCount) {
          payload.writeInt32LE(v, sysVarOffset + idx * 4);
        }
      }

      return encryptWolfPayload(payload, [0x41, 0x5a, 0x1f]);
    }

    function createSyntheticFlatWolfSave(variables: Record<string, number>): Buffer {
      const sysVarCount = 50;
      const payload = Buffer.alloc(4 + sysVarCount * 4);
      payload.writeInt32LE(sysVarCount, 0);
      for (const [k, v] of Object.entries(variables)) {
        const idx = Number.parseInt(k, 10);
        if (!Number.isNaN(idx) && idx >= 0 && idx < sysVarCount) {
          payload.writeInt32LE(v, 4 + idx * 4);
        }
      }
      return encryptWolfPayload(payload, [0x21, 0x32, 0x43]);
    }

    function createSyntheticMatrixWolfSave(tableIndex: number, varIndex: number, value: number): Buffer {
      const numTables = 10;
      const delimiter = Buffer.from('save/system.sav\0', 'utf8');
      const matrixHeader = Buffer.alloc(5);
      matrixHeader.writeInt32LE(numTables, 0);
      matrixHeader.writeUInt8(100, 4);
      const matrixBody = Buffer.alloc(numTables * 401);
      matrixBody.writeInt32LE(value, tableIndex * 401 + varIndex * 4);
      for (let t = 0; t < numTables - 1; t++) {
        matrixBody.writeUInt8(100, t * 401 + 400);
      }
      return encryptWolfPayload(Buffer.concat([delimiter, matrixHeader, matrixBody]), [0xaa, 0x55, 0x33]);
    }

    it('decodes and encodes Wolf RPG save files with 3-seed LCG stream cipher and checksum', async () => {
      const initialVars: Record<string, number> = {
        '0': 100,
        '1': 250,
        '5': 9999,
      };

      const rawBuffer = createSyntheticWolfSave(initialVars);

      // Decode
      const decoded = await YumeEngine.decodeSaveFile('wolf-sav', rawBuffer);
      assert.equal(decoded.$type, 'RpgWolfSavBinaryInspection');
      assert.equal(decoded.variables['0'], 100);
      assert.equal(decoded.variables['1'], 250);
      assert.equal(decoded.variables['5'], 9999);

      // Modify variables and re-encode
      decoded.variables['5'] = 88888;
      const encodedBuffer = await YumeEngine.encodeSaveFile('wolf-sav', decoded);

      // Verify checksum byte calculated in header[2]
      assert.ok(encodedBuffer.length >= 20);
      assert.notEqual(encodedBuffer[2], 0);

      // Re-decode encoded save
      const reDecoded = await YumeEngine.decodeSaveFile('wolf-sav', encodedBuffer);
      assert.equal(reDecoded.variables['5'], 88888);
      assert.equal(reDecoded.variables['0'], 100);
    });

    it('throws SaveCodecError("PARSE_FAILED") on truncated Wolf SAV buffer (< 20 bytes)', async () => {
      const truncated = Buffer.from([0x01, 0x02, 0x03]);
      assert.equal(WolfSavSaveCodec.sniff(truncated), false);
      await assert.rejects(
        async () => {
          await YumeEngine.decodeSaveFile('wolf-sav', truncated);
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          return true;
        }
      );
    });

    it('sniffs valid Tag-10, flat variable-array, and matrix Wolf SAV buffers (and re-encoded buffers) and rejects invalid/non-Wolf inputs fail-fast', async () => {
      // 1. Valid Tag-10 fixture + re-encoded buffer
      const tag10Buf = createSyntheticWolfSave({ '7': 1234 });
      assert.equal(WolfSavSaveCodec.sniff(tag10Buf), true);
      const tag10Decoded = await YumeEngine.decodeSaveFile('wolf-sav', tag10Buf);
      const tag10ReEncoded = await YumeEngine.encodeSaveFile('wolf-sav', tag10Decoded);
      assert.equal(WolfSavSaveCodec.sniff(tag10ReEncoded), true);

      // 2. Valid flat variable-array (non-Tag-10) fixture + re-encoded buffer
      const flatBuf = createSyntheticFlatWolfSave({ '3': 4567 });
      assert.equal(WolfSavSaveCodec.sniff(flatBuf), true);
      const flatDecoded = await YumeEngine.decodeSaveFile('wolf-sav', flatBuf);
      assert.equal(flatDecoded.variables['3'], 4567);
      const flatReEncoded = await YumeEngine.encodeSaveFile('wolf-sav', flatDecoded);
      assert.equal(WolfSavSaveCodec.sniff(flatReEncoded), true);

      // 3. Valid matrix fixture + re-encoded buffer
      const matrixBuf = createSyntheticMatrixWolfSave(2, 4, 7890);
      assert.equal(WolfSavSaveCodec.sniff(matrixBuf), true);
      const matrixDecoded = await YumeEngine.decodeSaveFile('wolf-sav', matrixBuf);
      assert.equal(matrixDecoded.variables['204'], 7890);
      const matrixReEncoded = await YumeEngine.encodeSaveFile('wolf-sav', matrixDecoded);
      assert.equal(WolfSavSaveCodec.sniff(matrixReEncoded), true);

      // 4. Corrupted checksum on an otherwise valid Wolf save
      const corruptedChecksumBuf = Buffer.from(tag10Buf);
      corruptedChecksumBuf[2] = (corruptedChecksumBuf[2] + 1) & 0xff;
      assert.equal(WolfSavSaveCodec.sniff(corruptedChecksumBuf), false);
      await assert.rejects(
        () => YumeEngine.decodeSaveFile('wolf-sav', corruptedChecksumBuf),
        (err: unknown) => err instanceof SaveCodecError && err.code === 'CHECKSUM_FAILED'
      );

      // 5. Checksum mismatch: crypt(Buffer.alloc(44, 0), [0, 0, 0]) sums to 0x8c (140) !== header[2] (0)
      const allZeroBuf = Buffer.alloc(64, 0);
      assert.equal(WolfSavSaveCodec.sniff(allZeroBuf), false);
      assert.equal(WolfSavSaveCodec.sniff(undefined), false);
      await assert.rejects(
        () => YumeEngine.decodeSaveFile('wolf-sav', undefined as unknown as Buffer),
        (err: unknown) => err instanceof SaveCodecError && err.code === 'PARSE_FAILED'
      );
      await assert.rejects(
        () => YumeEngine.decodeSaveFile('wolf-sav', allZeroBuf),
        (err: unknown) => err instanceof SaveCodecError && err.code === 'CHECKSUM_FAILED'
      );

      // 6. Checksum matches (header[2] === 0x8c === 140), but decrypted 44B payload has neither Tag-10/flat sysVars nor matrix
      const checksumValidNoTables = Buffer.alloc(64, 0);
      checksumValidNoTables[2] = 0x8c;
      assert.equal(WolfSavSaveCodec.sniff(checksumValidNoTables), false);
      await assert.rejects(
        () => YumeEngine.decodeSaveFile('wolf-sav', checksumValidNoTables),
        (err: unknown) => err instanceof SaveCodecError && err.code === 'PARSE_FAILED'
      );

      // 7. Base64 ASCII payload (e.g. Unity encrypted JSON .sav)
      const base64Payload = Buffer.from(
        Buffer.from('{"hp":100,"gold":500,"player":"Hero"}', 'utf8').toString('base64').repeat(4),
        'utf8'
      );
      assert.equal(WolfSavSaveCodec.sniff(base64Payload), false);
    });
  });


  describe('RPG Developer Bakin Codec (bakin-sgs)', () => {
    it('throws SaveCodecError("UNSUPPORTED_FORMAT") on decode and encode', async () => {
      const dummyBuf = Buffer.from('BAKIN_SGS_DATA');

      await assert.rejects(
        async () => {
          await YumeEngine.decodeSaveFile('bakin-sgs', dummyBuf);
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'UNSUPPORTED_FORMAT');
          return true;
        }
      );

      await assert.rejects(
        async () => {
          await YumeEngine.encodeSaveFile('bakin-sgs', {});
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'UNSUPPORTED_FORMAT');
          return true;
        }
      );
    });
  });

  describe('YumeEngine Automatic Strategy Matching via fileName Context', () => {
    it('dispatches to correct codec based on fileName extension', async () => {
      // .rpgsave
      const mvBuf = Buffer.from(LZString.compressToBase64(JSON.stringify({ gold: 100 })), 'utf8');
      const decodedMv = await YumeEngine.decodeSaveFile('', mvBuf, { fileName: 'file1.rpgsave' });
      assert.equal(decodedMv.gold, 100);

      // .save (Ren'Py)
      const renpyBuf = RenpyPickleSaveCodec.encode({ 'store.val': 42 });
      const decodedRenpy = await YumeEngine.decodeSaveFile('', renpyBuf, { fileName: '1-1-LT1.save' });
      assert.equal(decodedRenpy['store.val'], 42);

      // unknown strategy throws UNSUPPORTED_FORMAT
      await assert.rejects(
        async () => {
          await YumeEngine.decodeSaveFile('non_existent_engine_strategy', Buffer.from('data'));
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'UNSUPPORTED_FORMAT');
          return true;
        }
      );
    });

    it('detectSaveStrategy correctly identifies canonical strategy IDs', () => {
      assert.equal(YumeEngine.detectSaveStrategy('file.rpgsave'), 'rpg-maker-mv');
      assert.equal(YumeEngine.detectSaveStrategy('C:\\Games\\save\\file.RPGSAVE'), 'rpg-maker-mv');
      assert.equal(YumeEngine.detectSaveStrategy('save01.rmmzsave'), 'rpg-maker-mz');
      assert.equal(YumeEngine.detectSaveStrategy('SaveData01.sav'), 'wolf-sav');
      assert.equal(YumeEngine.detectSaveStrategy('1-LT1.save'), 'renpy-pickle');
      assert.equal(YumeEngine.detectSaveStrategy('slot1.sgs'), 'bakin-sgs');
      assert.equal(YumeEngine.detectSaveStrategy('GameSave.bin'), 'unity-binary-formatter');
      assert.equal(YumeEngine.detectSaveStrategy('savedata0.json'), 'keyed-json');
      assert.equal(YumeEngine.detectSaveStrategy('config.json'), 'pure-json');
      assert.equal(YumeEngine.detectSaveStrategy('save_01.json'), 'pure-json');

      // Invalid / unsupported
      assert.equal(YumeEngine.detectSaveStrategy(''), null);
      assert.equal(YumeEngine.detectSaveStrategy('   '), null);
      assert.equal(YumeEngine.detectSaveStrategy(null as any), null);
      assert.equal(YumeEngine.detectSaveStrategy(undefined as any), null);
      assert.equal(YumeEngine.detectSaveStrategy('game.exe'), null);
      assert.equal(YumeEngine.detectSaveStrategy('screenshot.png'), null);
    });

    it('isSupportedSaveFile returns true for supported formats and false otherwise', () => {
      assert.equal(YumeEngine.isSupportedSaveFile('save.rmmzsave'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('save.rpgsave'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('save.sav'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('save.save'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('save.sgs'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('save.bin'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('save.json'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('savedata.json'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('save.sol'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('save.es3'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('Save01.rxdata'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('Save01.rvdata'), true);
      assert.equal(YumeEngine.isSupportedSaveFile('Save01.rvdata2'), true);

      assert.equal(YumeEngine.isSupportedSaveFile('save.txt'), false);
      assert.equal(YumeEngine.isSupportedSaveFile('save.dat'), false);
      assert.equal(YumeEngine.isSupportedSaveFile(''), false);
    });

    it('listSupportedSaveExtensions returns sorted canonical extension list', () => {
      const extensions = YumeEngine.listSupportedSaveExtensions();
      assert.deepEqual(extensions, [
        '.bin',
        '.es3',
        '.json',
        '.rmmzsave',
        '.rpgsave',
        '.rvdata',
        '.rvdata2',
        '.rxdata',
        '.sav',
        '.save',
        '.sgs',
        '.sol',
      ]);
    });

    it('isCandidateSaveFile recognizes extensionless Unity ES3 files and rejects non-saves', () => {
      assert.equal(YumeEngine.isCandidateSaveFile('save.es3'), true);
      assert.equal(
        YumeEngine.isCandidateSaveFile('GameSaveSlot_0', Buffer.from('{"hp":100}', 'utf8'), {
          engine: 'unity',
          byteLength: 10,
        }),
        true
      );
      assert.equal(
        YumeEngine.isCandidateSaveFile('GameSaveSlot_0', Buffer.from([0x1f, 0x8b, 0x08, 0x00]), {
          engine: 'unity',
          byteLength: 40,
        }),
        true
      );
      assert.equal(
        YumeEngine.isCandidateSaveFile('GameSaveSlot_0', Buffer.alloc(32, 0xff), {
          engine: 'unity',
          byteLength: 48,
        }),
        true
      );
      // Reject non-unity engine, hidden files, files with non-save extensions, plain README, 17-byte blob
      assert.equal(
        YumeEngine.isCandidateSaveFile('GameSaveSlot_0', Buffer.from('{"hp":100}', 'utf8'), {
          engine: 'rpgmaker',
          byteLength: 10,
        }),
        false
      );
      assert.equal(
        YumeEngine.isCandidateSaveFile('.DS_Store', Buffer.alloc(32, 0xff), {
          engine: 'unity',
          byteLength: 32,
        }),
        false
      );
      assert.equal(
        YumeEngine.isCandidateSaveFile('Player.log', Buffer.from('{"hp":100}', 'utf8'), {
          engine: 'unity',
          byteLength: 10,
        }),
        false
      );
      assert.equal(
        YumeEngine.isCandidateSaveFile('README', Buffer.from('This is a 48-byte plain text readme file here!!', 'utf8'), {
          engine: 'unity',
          byteLength: 47,
        }),
        false
      );
      assert.equal(
        YumeEngine.isCandidateSaveFile('blob', Buffer.alloc(17, 0xff), {
          engine: 'unity',
          byteLength: 17,
        }),
        false
      );
    });
  });

});
