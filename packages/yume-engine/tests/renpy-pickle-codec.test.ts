  import { describe, it } from 'node:test';
  import * as assert from 'node:assert/strict';
  import * as fs from 'node:fs';
  import * as path from 'node:path';
  import * as child_process from 'node:child_process';
  import {
    YumeEngine,
    SaveCodecError,
    RenpyPickleSaveCodec,
    SandboxedPickleParser,
    StalenessTracker,
    PickleGlobal,
    PickleInstance,
    ZipContainer,
    decodeSaveFile,
    encodeSaveFile,
  } from '../dist/index.js';

  describe('Ren\'Py Pure TypeScript Sandboxed Pickle Parser (renpy-pickle)', () => {
    it('decodes primitive pickle values (integers, strings, booleans, lists, dicts, sets, tuples)', () => {
      // Create pickle protocol 2 stream
      const storeObj = {
        'store.money': 5000,
        'store.playerName': 'Protagonist',
        'store.cleared': true,
        'store.skills': ['Fireball', 'Heal'],
        'store.affinity': { hero: 90, companion: 75 },
      };

      const pickleBuf = SandboxedPickleParser.serialize([storeObj]);
      const parsed = SandboxedPickleParser.parse(pickleBuf);

      assert.ok(Array.isArray(parsed));
      assert.equal(parsed[0]['store.money'], 5000);
      assert.equal(parsed[0]['store.playerName'], 'Protagonist');
      assert.equal(parsed[0]['store.cleared'], true);
      assert.deepEqual(parsed[0]['store.skills'], ['Fireball', 'Heal']);
      assert.equal(parsed[0]['store.affinity'].hero, 90);
    });

    it('decodes and encodes full Ren\'Py .save ZIP containers round-trip', async () => {
      const saveState = {
        'store.money': 12000,
        'store.chapter': 3,
        'store.unlocked_gallery': true,
      };

      // Encode into zip
      const zipBuffer = RenpyPickleSaveCodec.encode(saveState, true);
      assert.ok(zipBuffer.length > 30);
      assert.equal(zipBuffer.readUInt32LE(0), 0x04034b50); // ZIP signature

      // Decode
      const decoded = await YumeEngine.decodeSaveFile('renpy-pickle', zipBuffer);
      assert.equal(decoded.$type, 'RenpySave');
      assert.equal(decoded['store.money'], 12000);
      assert.equal(decoded['store.chapter'], 3);
      assert.equal(decoded['store.unlocked_gallery'], true);

      // Modify and re-encode
      decoded['store.money'] = 999999;
      const modifiedZip = await YumeEngine.encodeSaveFile('renpy-pickle', decoded);

      // Re-decode
      const reDecoded = await YumeEngine.decodeSaveFile('renpy-pickle', modifiedZip);
      assert.equal(reDecoded['store.money'], 999999);
      assert.equal(reDecoded['store.chapter'], 3);
    });

    it('safely deserializes callable and reduction opcodes (GLOBAL, STACK_GLOBAL, NEWOBJ, REDUCE, BUILD) into sandbox instances without code execution', () => {
      // 1. GLOBAL opcode 0x63 ('c') - os.system deserializes to PickleGlobal('os', 'system')
      const globalBuf = Buffer.from([
        0x80, 0x02, 0x63, 0x6f, 0x73, 0x0a, 0x73, 0x79, 0x73, 0x74, 0x65, 0x6d, 0x0a, 0x2e,
      ]);
      const globalParsed = SandboxedPickleParser.parse(globalBuf);
      assert.ok(globalParsed instanceof PickleGlobal);
      assert.equal(globalParsed.module, 'os');
      assert.equal(globalParsed.name, 'system');

      // 2. STACK_GLOBAL opcode 0x93 (protocol 4)
      const stackGlobalBuf = Buffer.from([
        0x80, 0x04, 0x8c, 0x02, 0x6f, 0x73, 0x8c, 0x06, 0x73, 0x79, 0x73, 0x74, 0x65, 0x6d, 0x93, 0x2e,
      ]);
      const stackGlobalParsed = SandboxedPickleParser.parse(stackGlobalBuf);
      assert.ok(stackGlobalParsed instanceof PickleGlobal);
      assert.equal(stackGlobalParsed.module, 'os');
      assert.equal(stackGlobalParsed.name, 'system');

      // 3. renpy.rollback.deleted maps to { $renpy_deleted: true }
      const deletedBuf = Buffer.from([
        0x80, 0x04, 0x8c, 0x0e, 0x72, 0x65, 0x6e, 0x70, 0x79, 0x2e, 0x72, 0x6f, 0x6c, 0x6c, 0x62,
        0x61, 0x63, 0x6b, 0x8c, 0x07, 0x64, 0x65, 0x6c, 0x65, 0x74, 0x65, 0x64, 0x93, 0x2e,
      ]);
      const deletedParsed = SandboxedPickleParser.parse(deletedBuf);
      assert.deepEqual(deletedParsed, { $renpy_deleted: true });

      // 4. NEWOBJ opcode 0x81 on custom class constructs safe PickleInstance
      const newObjBuf = Buffer.from([
        0x80, 0x02, 0x63, 0x6d, 0x79, 0x6d, 0x6f, 0x64, 0x0a, 0x4d, 0x79, 0x43, 0x6c, 0x61, 0x73,
        0x73, 0x0a, 0x29, 0x81, 0x2e,
      ]);
      const newObjParsed = SandboxedPickleParser.parse(newObjBuf);
      assert.ok(newObjParsed instanceof PickleInstance);
      assert.equal(newObjParsed.cls.module, 'mymod');
      assert.equal(newObjParsed.cls.name, 'MyClass');

      // 5. REDUCE opcode 0x52 on callable
      const reduceBuf = Buffer.from([
        0x80, 0x02, 0x63, 0x6d, 0x79, 0x6d, 0x6f, 0x64, 0x0a, 0x6d, 0x79, 0x66, 0x75, 0x6e, 0x63,
        0x0a, 0x28, 0x4b, 0x01, 0x4b, 0x02, 0x74, 0x52, 0x2e,
      ]);
      const reduceParsed = SandboxedPickleParser.parse(reduceBuf);
      assert.ok(reduceParsed instanceof PickleInstance);
      assert.deepEqual(reduceParsed.args, [1, 2]);

      // 6. BUILD opcode 0x62 on PickleInstance populates dict safely and blocks prototype pollution
      const buildBuf = Buffer.from([
        0x80, 0x02, 0x63, 0x6d, 0x79, 0x6d, 0x6f, 0x64, 0x0a, 0x4d, 0x79, 0x43, 0x6c, 0x61, 0x73,
        0x73, 0x0a, 0x29, 0x81, 0x7d, 0x28, 0x8c, 0x05, 0x73, 0x63, 0x6f, 0x72, 0x65, 0x4b, 0x64,
        0x8c, 0x09, 0x5f, 0x5f, 0x70, 0x72, 0x6f, 0x74, 0x6f, 0x5f, 0x5f, 0x8c, 0x03, 0x62, 0x61,
        0x64, 0x75, 0x62, 0x2e,
      ]);
      const buildParsed = SandboxedPickleParser.parse(buildBuf);
      assert.ok(buildParsed instanceof PickleInstance);
      assert.equal(buildParsed.dict.score, 100);
      assert.equal((buildParsed.dict as any).__proto__?.polluted, undefined);
    });

    it('safely handles protocol 4/5 extended opcodes (BINUNICODE8, BINBYTES8, BYTEARRAY8, PERSID, BINPERSID)', () => {
      // 1. BINUNICODE8 (0x8d)
      const u8Payload = Buffer.from('hello_unicode_8', 'utf8');
      const u8Buf = Buffer.alloc(11 + u8Payload.length + 1);
      u8Buf[0] = 0x80;
      u8Buf[1] = 0x05;
      u8Buf[2] = 0x8d;
      u8Buf.writeBigUInt64LE(BigInt(u8Payload.length), 3);
      u8Payload.copy(u8Buf, 11);
      u8Buf[u8Buf.length - 1] = 0x2e;
      assert.equal(SandboxedPickleParser.parse(u8Buf), 'hello_unicode_8');

      // 2. BINBYTES8 (0x8e)
      const b8Payload = Buffer.from([0x01, 0x02, 0x03, 0x04]);
      const b8Buf = Buffer.alloc(11 + b8Payload.length + 1);
      b8Buf[0] = 0x80;
      b8Buf[1] = 0x05;
      b8Buf[2] = 0x8e;
      b8Buf.writeBigUInt64LE(BigInt(b8Payload.length), 3);
      b8Payload.copy(b8Buf, 11);
      b8Buf[b8Buf.length - 1] = 0x2e;
      assert.deepEqual(SandboxedPickleParser.parse(b8Buf), b8Payload);

      // 3. BYTEARRAY8 (0x96)
      const ba8Payload = Buffer.from([0xaa, 0xbb, 0xcc]);
      const ba8Buf = Buffer.alloc(11 + ba8Payload.length + 1);
      ba8Buf[0] = 0x80;
      ba8Buf[1] = 0x05;
      ba8Buf[2] = 0x96;
      ba8Buf.writeBigUInt64LE(BigInt(ba8Payload.length), 3);
      ba8Payload.copy(ba8Buf, 11);
      ba8Buf[ba8Buf.length - 1] = 0x2e;
      assert.deepEqual(SandboxedPickleParser.parse(ba8Buf), ba8Payload);

      // 4. PERSID (0x50) & BINPERSID (0x51)
      const persidBuf = Buffer.from([0x80, 0x02, 0x50, 0x6d, 0x79, 0x5f, 0x70, 0x69, 0x64, 0x0a, 0x2e]);
      assert.deepEqual(SandboxedPickleParser.parse(persidBuf), { $persid: 'my_pid' });

      const binpersidBuf = Buffer.from([
        0x80, 0x02, 0x8c, 0x07, 0x62, 0x69, 0x6e, 0x5f, 0x70, 0x69, 0x64, 0x51, 0x2e,
      ]);
      assert.deepEqual(SandboxedPickleParser.parse(binpersidBuf), { $persid: 'bin_pid' });
    });

    it('scanRootsOffsets accurately skips nested marks and only targets root store variables', () => {
      const storeWithNested = {
        'store.count': 42,
        'store.nested_items': ['sub_a', 'sub_b'],
        'store.nested_map': { inner_key: 'inner_val' },
        'store.player': 'Hero',
      };
      const logBuf = SandboxedPickleParser.serialize([storeWithNested]);
      const scan = SandboxedPickleParser.scanRootsOffsets(logBuf);

      assert.ok(scan.rootsOffsets.has('store.count'));
      assert.ok(scan.rootsOffsets.has('store.player'));
      // Internal list elements and inner_key must NOT be top-level roots
      assert.equal(scan.rootsOffsets.has('sub_a'), false);
      assert.equal(scan.rootsOffsets.has('sub_b'), false);
      assert.equal(scan.rootsOffsets.has('inner_key'), false);
      assert.equal(scan.rootsOffsets.has('inner_val'), false);
    });

    it('preserves hadMemoize opcode when primitive types change during surgical encode', () => {
      const numBuf = SandboxedPickleParser.serializePrimitiveValue(100, true);
      assert.equal(numBuf[numBuf.length - 1], 0x94);

      const boolBuf = SandboxedPickleParser.serializePrimitiveValue(true, true);
      assert.equal(boolBuf[boolBuf.length - 1], 0x94);

      const nullBuf = SandboxedPickleParser.serializePrimitiveValue(null, true);
      assert.equal(nullBuf[nullBuf.length - 1], 0x94);

      const strBuf = SandboxedPickleParser.serializePrimitiveValue('hello', true);
      assert.equal(strBuf[strBuf.length - 1], 0x94);

      // Without memoize
      const unmemoizedNum = SandboxedPickleParser.serializePrimitiveValue(100, false);
      assert.notEqual(unmemoizedNum[unmemoizedNum.length - 1], 0x94);
    });

    it('preserves multi-entry ZIP containers (screenshot.png, json, extra_info, signatures) and performs surgical variable patching', async () => {
      // 1. Build a multi-entry synthetic ZIP matching Ren'Py container structure
      const initialStore = {
        'store.money': 500,
        'store.chapter': 1,
        'store.character_name': 'Protagonist',
      };
      const initialLogPickle = SandboxedPickleParser.serialize([initialStore]);
      const fakeScreenshot = Buffer.from('FAKE_PNG_IMAGE_DATA_BYTES');
      const fakeJson = Buffer.from('{"_version": "1.0", "_save_name": "Test Save"}', 'utf8');
      const fakeExtraInfo = Buffer.from('extra_game_info', 'utf8');
      const fakeRenpyVersion = Buffer.from("Ren'Py 8.3.0", 'utf8');
      const fakeSignatures = Buffer.from('signature test_signature_data\n', 'utf8');

      const originalZip = ZipContainer.buildZip([
        { fileName: 'screenshot.png', data: fakeScreenshot, compressionMethod: 8 },
        { fileName: 'extra_info', data: fakeExtraInfo, compressionMethod: 8 },
        { fileName: 'json', data: fakeJson, compressionMethod: 8 },
        { fileName: 'renpy_version', data: fakeRenpyVersion, compressionMethod: 8 },
        { fileName: 'log', data: initialLogPickle, compressionMethod: 8 },
        { fileName: 'signatures', data: fakeSignatures, compressionMethod: 8 },
      ]);

      // 2. Decode save via YumeEngine
      const decoded = await YumeEngine.decodeSaveFile('renpy-pickle', originalZip);
      assert.equal(decoded.$type, 'RenpySave');
      assert.equal(decoded['store.money'], 500);
      assert.equal(decoded['store.chapter'], 1);
      assert.equal(decoded['store.character_name'], 'Protagonist');

      // 3. Modify existing variable and insert a new variable
      decoded['store.money'] = 999999;
      decoded['store.new_bonus_item'] = 'DragonSword';

      // 4. Encode save with original buffer context
      const modifiedZip = await YumeEngine.encodeSaveFile('renpy-pickle', decoded, {
        options: { originalBuffer: originalZip },
      });

      // 5. Verify all non-log entries are preserved
      const extractedEntries = ZipContainer.extractEntries(modifiedZip);
      const fileNames = extractedEntries.map((e) => e.fileName);
      assert.ok(fileNames.includes('screenshot.png'));
      assert.ok(fileNames.includes('extra_info'));
      assert.ok(fileNames.includes('json'));
      assert.ok(fileNames.includes('renpy_version'));
      assert.ok(fileNames.includes('log'));
      assert.ok(fileNames.includes('signatures'));

      const screenshotEntry = extractedEntries.find((e) => e.fileName === 'screenshot.png')!;
      assert.deepEqual(screenshotEntry.data, fakeScreenshot);
      const jsonEntry = extractedEntries.find((e) => e.fileName === 'json')!;
      assert.deepEqual(jsonEntry.data, fakeJson);

      // 6. Decode modified save and verify variables
      const reDecoded = await YumeEngine.decodeSaveFile('renpy-pickle', modifiedZip);
      assert.equal(reDecoded['store.money'], 999999);
      assert.equal(reDecoded['store.chapter'], 1);
      assert.equal(reDecoded['store.new_bonus_item'], 'DragonSword');
    });

    it('loads, surgically modifies, and verifies real Sukidara save files without corruption', async () => {
      const sukidaraSaveDir = 'D:\\Games\\H Games\\Sukidara-v1.70-pc\\Sukidara-v1.70-pc\\game\\saves';
      const sampleSavePath = path.join(sukidaraSaveDir, '3-4-LT1.save');
      const pythonExe = 'D:\\Games\\H Games\\Sukidara-v1.70-pc\\Sukidara-v1.70-pc\\lib\\py3-windows-x86_64\\python.exe';

      if (!fs.existsSync(sampleSavePath)) {
        return; // Skip if game directory is not mounted on the current machine
      }

      const originalSaveBuf = fs.readFileSync(sampleSavePath);

      // 1. Decode real Ren'Py save
      const decoded = await YumeEngine.decodeSaveFile('renpy-pickle', originalSaveBuf, {
        fileName: '3-4-LT1.save',
        options: { savePath: sampleSavePath },
      });

      assert.equal(decoded.$type, 'RenpySave');
      assert.ok(typeof decoded['store.money'] === 'number');
      const originalMoney = decoded['store.money'];

      // 2. Modify money and insert new variable
      decoded['store.money'] = 987654;
      decoded['store.yumeshelf_test_token'] = 424242;

      // 3. Surgically encode modified save
      const modifiedSaveBuf = await YumeEngine.encodeSaveFile('renpy-pickle', decoded, {
        fileName: '3-4-LT1.save',
        options: { originalBuffer: originalSaveBuf },
      });

      assert.ok(modifiedSaveBuf.length > 30);
      assert.equal(modifiedSaveBuf.readUInt32LE(0), 0x04034b50); // ZIP magic

      // 4. Verify round-trip decoding in YumeEngine
      const reDecoded = await YumeEngine.decodeSaveFile('renpy-pickle', modifiedSaveBuf, {
        fileName: '3-4-LT1.save',
      });
      assert.equal(reDecoded['store.money'], 987654);
      assert.equal(reDecoded['store.yumeshelf_test_token'], 424242);

      // 5. Verify unpickling with Sukidara bundled CPython runtime if available
      if (fs.existsSync(pythonExe)) {
        const tempTestPath = path.join(sukidaraSaveDir, '_headless_test_temp.save');
        try {
          fs.writeFileSync(tempTestPath, modifiedSaveBuf);
          const pyScript = `
import zipfile, pickle, io, sys

with zipfile.ZipFile(r'${tempTestPath.replace(/\\/g, '\\\\')}') as z:
    log_data = z.read('log')

class SafeUnpickler(pickle.Unpickler):
    def find_class(self, module, name):
        if name == 'RevertableList':
            class RL(list):
                def __setstate__(self, s): pass
            return RL
        if name == 'RevertableDict':
            class RD(dict):
                def __setstate__(self, s): pass
            return RD
        if name == 'RevertableSet':
            class RS(set):
                def __setstate__(self, s): pass
            return RS
        class St:
            def __init__(self, *a): pass
            def __setstate__(self, s): pass
        return St

roots, rollback = SafeUnpickler(io.BytesIO(log_data)).load()
assert roots['store.money'] == 987654, f"store.money mismatch: {roots.get('store.money')}"
assert roots['store.yumeshelf_test_token'] == 424242, f"new var mismatch: {roots.get('store.yumeshelf_test_token')}"
print("PYTHON_UNPICKLE_OK")
`;
          const result = child_process.execFileSync(pythonExe, ['-c', pyScript], {
            encoding: 'utf8',
            timeout: 10000,
          });
          assert.ok(result.includes('PYTHON_UNPICKLE_OK'));
        } finally {
          try {
            if (fs.existsSync(tempTestPath)) fs.unlinkSync(tempTestPath);
          } catch {}
        }
      }
    });

    it('loads, surgically modifies, and verifies multi-frame real Sukidara save files (_tracesave-1-LT1.save)', async () => {
      const sukidaraSaveDir = 'D:\\Games\\H Games\\Sukidara-v1.70-pc\\Sukidara-v1.70-pc\\game\\saves';
      const sampleSavePath = path.join(sukidaraSaveDir, '_tracesave-1-LT1.save');
      const pythonExe =
        'D:\\Games\\H Games\\Sukidara-v1.70-pc\\Sukidara-v1.70-pc\\lib\\py3-windows-x86_64\\python.exe';

      if (!fs.existsSync(sampleSavePath)) {
        return; // Skip if game directory is not mounted
      }

      const originalSaveBuf = fs.readFileSync(sampleSavePath);

      // 1. Decode multi-frame save
      const decoded = await YumeEngine.decodeSaveFile('renpy-pickle', originalSaveBuf, {
        fileName: '_tracesave-1-LT1.save',
        options: { savePath: sampleSavePath },
      });

      assert.equal(decoded.$type, 'RenpySave');
      assert.ok(typeof decoded['store.current_inset_id'] === 'number');

      // 2. Modify existing variable in frame 0 and insert new variable before SETITEMS in frame 1
      decoded['store.current_inset_id'] = 777888;
      decoded['store.yumeshelf_multiframe_token'] = 'MultiFrameSuccess';

      // 3. Surgically encode modified save
      const modifiedSaveBuf = await YumeEngine.encodeSaveFile('renpy-pickle', decoded, {
        fileName: '_tracesave-1-LT1.save',
        options: { originalBuffer: originalSaveBuf },
      });

      assert.ok(modifiedSaveBuf.length > 30);
      assert.equal(modifiedSaveBuf.readUInt32LE(0), 0x04034b50);

      // 4. Verify round-trip decoding in YumeEngine
      const reDecoded = await YumeEngine.decodeSaveFile('renpy-pickle', modifiedSaveBuf, {
        fileName: '_tracesave-1-LT1.save',
      });
      assert.equal(reDecoded['store.current_inset_id'], 777888);
      assert.equal(reDecoded['store.yumeshelf_multiframe_token'], 'MultiFrameSuccess');

      // 5. Verify unpickling with Sukidara bundled CPython runtime
      if (fs.existsSync(pythonExe)) {
        const tempTestPath = path.join(sukidaraSaveDir, '_headless_multiframe_temp.save');
        try {
          fs.writeFileSync(tempTestPath, modifiedSaveBuf);
          const pyScript = `
import zipfile, pickle, io, sys

with zipfile.ZipFile(r'${tempTestPath.replace(/\\/g, '\\\\')}') as z:
    log_data = z.read('log')

class SafeUnpickler(pickle.Unpickler):
    def find_class(self, module, name):
        if name == 'RevertableList':
            class RL(list):
                def __setstate__(self, s): pass
            return RL
        if name == 'RevertableDict':
            class RD(dict):
                def __setstate__(self, s): pass
            return RD
        if name == 'RevertableSet':
            class RS(set):
                def __setstate__(self, s): pass
            return RS
        class St:
            def __init__(self, *a): pass
            def __setstate__(self, s): pass
        return St

roots, rollback = SafeUnpickler(io.BytesIO(log_data)).load()
assert roots['store.current_inset_id'] == 777888, f"current_inset_id mismatch: {roots.get('store.current_inset_id')}"
assert roots['store.yumeshelf_multiframe_token'] == 'MultiFrameSuccess', f"new token mismatch: {roots.get('store.yumeshelf_multiframe_token')}"
print("MULTIFRAME_PYTHON_UNPICKLE_OK")
`;
          const result = child_process.execFileSync(pythonExe, ['-c', pyScript], {
            encoding: 'utf8',
            timeout: 10000,
          });
          assert.ok(result.includes('MULTIFRAME_PYTHON_UNPICKLE_OK'));
        } finally {
          try {
            if (fs.existsSync(tempTestPath)) fs.unlinkSync(tempTestPath);
          } catch {}
        }
      }
    });

    it('enforces memory and recursion limit protections', () => {
      // Pickle with infinite nested marks exceeding MAX_STACK_SIZE
      const depth = 25000;
      const stackOverflowBuf = Buffer.alloc(depth + 3);
      stackOverflowBuf[0] = 0x80;
      stackOverflowBuf[1] = 0x02;
      for (let i = 0; i < depth; i++) {
        stackOverflowBuf[2 + i] = 0x28; // MARK
      }
      stackOverflowBuf[depth + 2] = 0x2e; // STOP

      assert.throws(
        () => SandboxedPickleParser.parse(stackOverflowBuf),
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          return true;
        }
      );
    });

    it('decodes large Electric Sheep save (1-3-LT1.save, 5MB log, 1M+ opcodes) with early exit and surgically modifies without corruption', async () => {
      const sheepSaveDir = 'D:\\Games\\H Games\\ElectricSheep-0.8.10-pc\\game\\saves';
      const sampleSavePath = path.join(sheepSaveDir, '1-3-LT1.save');
      const pythonExe = 'D:\\Games\\H Games\\ElectricSheep-0.8.10-pc\\lib\\py3-windows-x86_64\\python.exe';

      if (!fs.existsSync(sampleSavePath)) {
        return; // Skip if game directory is not mounted
      }

      const originalSaveBuf = fs.readFileSync(sampleSavePath);

      // 1. Decode real 5MB save via YumeEngine (must finish quickly via early exit)
      const startTime = Date.now();
      const decoded = await YumeEngine.decodeSaveFile('renpy-pickle', originalSaveBuf, {
        fileName: '1-3-LT1.save',
        options: { savePath: sampleSavePath },
      });
      const decodeDuration = Date.now() - startTime;

      assert.equal(decoded.$type, 'RenpySave');
      assert.ok(typeof decoded['store.nightpasscost'] === 'number');
      assert.ok(decodeDuration < 5000, `Decode took too long: ${decodeDuration}ms`);

      // 2. Modify existing store variable and add a new store variable
      decoded['store.nightpasscost'] = 777888;
      decoded['store.yumeshelf_early_exit_token'] = 'EarlyExitBoostSuccess';

      // 3. Surgically encode modified save
      const modifiedSaveBuf = await YumeEngine.encodeSaveFile('renpy-pickle', decoded, {
        fileName: '1-3-LT1.save',
        options: { originalBuffer: originalSaveBuf },
      });

      assert.ok(modifiedSaveBuf.length > 30);
      assert.equal(modifiedSaveBuf.readUInt32LE(0), 0x04034b50); // ZIP magic

      // 4. Verify round-trip decoding in YumeEngine
      const reDecoded = await YumeEngine.decodeSaveFile('renpy-pickle', modifiedSaveBuf, {
        fileName: '1-3-LT1.save',
      });
      assert.equal(reDecoded['store.nightpasscost'], 777888);
      assert.equal(reDecoded['store.yumeshelf_early_exit_token'], 'EarlyExitBoostSuccess');

      // 5. Verify unpickling with Electric Sheep bundled CPython runtime
      if (fs.existsSync(pythonExe)) {
        const tempTestPath = path.join(sheepSaveDir, '_headless_sheep_test_temp.save');
        try {
          fs.writeFileSync(tempTestPath, modifiedSaveBuf);
          const pyScript = `
import zipfile, pickle, io, sys

with zipfile.ZipFile(r'${tempTestPath.replace(/\\/g, '\\\\')}') as z:
    log_data = z.read('log')

class SafeUnpickler(pickle.Unpickler):
    def find_class(self, module, name):
        if name == 'RevertableList':
            class RL(list):
                def __setstate__(self, s): pass
            return RL
        if name == 'RevertableDict':
            class RD(dict):
                def __setstate__(self, s): pass
            return RD
        if name == 'RevertableSet':
            class RS(set):
                def __setstate__(self, s): pass
            return RS
        class St:
            def __init__(self, *a, **k): pass
            def __setstate__(self, s): pass
        return St

roots, rollback = SafeUnpickler(io.BytesIO(log_data)).load()
assert roots['store.nightpasscost'] == 777888, f"nightpasscost mismatch: {roots.get('store.nightpasscost')}"
assert roots['store.yumeshelf_early_exit_token'] == 'EarlyExitBoostSuccess', f"token mismatch: {roots.get('store.yumeshelf_early_exit_token')}"
print("SHEEP_PYTHON_UNPICKLE_OK")
`;
          const result = child_process.execFileSync(pythonExe, ['-c', pyScript], {
            encoding: 'utf8',
            timeout: 15000,
          });
          assert.ok(result.includes('SHEEP_PYTHON_UNPICKLE_OK'));
        } finally {
          try {
            if (fs.existsSync(tempTestPath)) fs.unlinkSync(tempTestPath);
          } catch {}
        }
      }
    });

    it('supports chunked asynchronous parsing with progress reporting and cancellation', async () => {
      // Create a multi-item pickle buffer
      const testObj = {
        'store.gold': 1000,
        'store.name': 'Alice',
        'store.items': [1, 2, 3],
      };
      const pickleBuf = SandboxedPickleParser.serialize([testObj]);

      const progressSnapshots: any[] = [];
      const parsed = await SandboxedPickleParser.parseAsync(pickleBuf, {
        onProgress: (p) => progressSnapshots.push(p),
      });

      assert.ok(Array.isArray(parsed));
      assert.equal(parsed[0]['store.gold'], 1000);

      // Verify standardized progress format with unit: bytes
      if (progressSnapshots.length > 0) {
        const last = progressSnapshots[progressSnapshots.length - 1];
        assert.equal(typeof last.current, 'number');
        assert.equal(typeof last.total, 'number');
        assert.equal(typeof last.percent, 'number');
        assert.equal(last.unit, 'bytes');
        assert.equal(last.pos, last.current);
        assert.equal(last.totalBytes, last.total);
      }

      // Verify cancellation
      await assert.rejects(
        async () => {
          await SandboxedPickleParser.parseAsync(pickleBuf, {
            shouldCancel: () => true,
          });
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.ok(err.message.includes('cancelled'));
          return true;
        }
      );
    });

    it('enforces staleness timeout when parsing stalls without byte progress', async () => {
      const infiniteLoopBuf = Buffer.from([0x80, 0x02, 0x7d, 0x2e]);
      await assert.rejects(
        async () => {
          await SandboxedPickleParser.parseAsync(infiniteLoopBuf, {
            stalenessTimeoutMs: -1, // Force immediate staleness timeout
          });
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.ok(err.message.includes('stalled'));
          return true;
        }
      );
    });

    it('early exits cleanly without parsing trailing rollback log even when globals or instances precede roots dict', () => {
      // Stream structure: PROTO 2, GLOBAL foo.bar, MARK, POP_MARK, EMPTY_DICT (roots), MARK, 'store.key', 123, SETITEMS, trailing unpickled opcodes
      const prefixOpcodes = [
        0x80, 0x02,
        0x63, ...Buffer.from('foo\nbar\n', 'latin1'), // GLOBAL foo.bar
        0x28, // MARK
        0x31, // POP_MARK
        0x7d, // EMPTY_DICT (roots dict)
        0x28, // MARK (roots dict items)
        0x58, 0x09, 0x00, 0x00, 0x00, ...Buffer.from('store.key'), // BINUNICODE
        0x4b, 0x7b, // BININT1 123
        0x75, // SETITEMS
      ];
      // Append 1,000 POP opcodes to simulate a large trailing rollback history
      const trailing = new Array(1000).fill(0x30);
      const fullStream = Buffer.concat([
        Buffer.from(prefixOpcodes),
        Buffer.from(trailing),
        Buffer.from([0x2e]), // STOP
      ]);

      // Verify early exit extracts roots dict immediately
      const parsed = SandboxedPickleParser.parse(fullStream, { earlyExitRoots: true });
      assert.ok(parsed && typeof parsed === 'object');
      assert.equal(parsed['store.key'], 123);

      // Verify scanRootsOffsets correctly identifies rootsOffsets and setitemsPos
      const scan = SandboxedPickleParser.scanRootsOffsets(fullStream);
      assert.notEqual(scan.setitemsPos, -1);
      assert.ok(scan.rootsOffsets.has('store.key'));
      assert.equal(scan.rootsOffsets.get('store.key')?.oldVal, 123);
    });

    it('supports context.options.earlyExit to choose between fast early exit and full rollback parsing', async () => {
      // Stream: PROTO 2, EMPTY_DICT (roots), MARK, 'store.val', 10, SETITEMS, trailing MARK/POP_MARK pairs, STOP
      const trailing = [];
      for (let i = 0; i < 500; i++) {
        trailing.push(0x28, 0x31); // MARK (0x28), POP_MARK (0x31)
      }
      const stream = Buffer.concat([
        Buffer.from([0x80, 0x02, 0x7d, 0x28]),
        Buffer.from([0x58, 0x09, 0x00, 0x00, 0x00]),
        Buffer.from('store.val'),
        Buffer.from([0x4b, 0x0a]),
        Buffer.from([0x75]),
        Buffer.from(trailing),
        Buffer.from([0x2e]), // STOP
      ]);

      // 1. Default (earlyExit: true) fast path with progress completion reporting
      let defaultProgressCalled = false;
      const decodedDefault = await RenpyPickleSaveCodec.decode(stream, {
        fileName: 'test.save',
        options: {
          onProgress: (p) => {
            defaultProgressCalled = true;
            assert.equal(p.unit, 'bytes');
            assert.equal(p.percent, 100);
          },
        },
      });
      assert.equal(decodedDefault['store.val'], 10);
      assert.ok(defaultProgressCalled);

      // 2. Explicit earlyExit: true
      const decodedEarly = await RenpyPickleSaveCodec.decode(stream, {
        fileName: 'test.save',
        options: { earlyExit: true },
      });
      assert.equal(decodedEarly['store.val'], 10);

      // 3. Explicit earlyExit: false parses full history, reports progress, and exposes _rollback non-enumerably
      const streamWithRollback = Buffer.concat([
        Buffer.from([0x80, 0x02, 0x28]), // PROTO 2, MARK
        Buffer.from([0x7d, 0x28, 0x58, 0x09, 0x00, 0x00, 0x00]),
        Buffer.from('store.val'),
        Buffer.from([0x4b, 0x0a, 0x75]), // SETITEMS for roots
        Buffer.from([0x58, 0x08, 0x00, 0x00, 0x00]),
        Buffer.from('rollback'), // second item in tuple: rollback history
        Buffer.from([0x74, 0x2e]), // TUPLE, STOP
      ]);

      let progressReported = false;
      const decodedFull = await RenpyPickleSaveCodec.decode(streamWithRollback, {
        fileName: 'test.save',
        options: {
          earlyExit: false,
          onProgress: (p) => {
            progressReported = true;
            assert.equal(p.unit, 'bytes');
          },
        },
      });
      assert.equal(decodedFull['store.val'], 10);
      assert.ok(progressReported);
      assert.equal((decodedFull as any)._rollback, 'rollback');
      assert.equal(Object.keys(decodedFull).includes('_rollback'), false);
    });

    it('configures staleness timeout via context.options.stalenessTimeoutMs and does not hardcode 10s', async () => {
      const infiniteLoopBuf = Buffer.from([0x80, 0x02, 0x7d, 0x2e]);

      // 1. When stalenessTimeoutMs is configured with earlyExit: false
      await assert.rejects(
        async () => {
          await RenpyPickleSaveCodec.decode(infiniteLoopBuf, {
            fileName: 'test.save',
            options: { earlyExit: false, stalenessTimeoutMs: -1 },
          });
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.ok(err.message.includes('stalled'));
          return true;
        }
      );

      // 2. When stalenessTimeoutMs is configured with earlyExit: true (default) - must NOT swallow stall error
      await assert.rejects(
        async () => {
          await RenpyPickleSaveCodec.decode(infiniteLoopBuf, {
            fileName: 'test.save',
            options: { earlyExit: true, stalenessTimeoutMs: -1 },
          });
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.ok(err.message.includes('stalled'));
          return true;
        }
      );

      // 3. When custom stalenessTracker instance is provided via context.options
      const customTracker = new StalenessTracker({
        timeoutMs: -1,
        operationName: 'CustomRenpyTracker',
      });
      await assert.rejects(
        async () => {
          await RenpyPickleSaveCodec.decode(infiniteLoopBuf, {
            fileName: 'test.save',
            options: { stalenessTracker: customTracker },
          });
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.ok(err.message.includes('CustomRenpyTracker stalled'));
          return true;
        }
      );

      // 4. When custom stalenessTracker has custom formatErrorMessage without 'stalled', it aborts earlyExit directly
      let earlyUpdateCount = 0;
      const customFormatTracker = new StalenessTracker({
        timeoutMs: -1,
        operationName: 'NonStalledCustomTracker',
        formatErrorMessage: () => 'Watchdog timeout triggered',
      });
      const origUpdate = customFormatTracker.update.bind(customFormatTracker);
      customFormatTracker.update = function(pos, now) {
        earlyUpdateCount++;
        return origUpdate(pos, now);
      };

      await assert.rejects(
        async () => {
          await RenpyPickleSaveCodec.decode(infiniteLoopBuf, {
            fileName: 'test.save',
            options: { stalenessTracker: customFormatTracker },
          });
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.equal(err.message, 'Watchdog timeout triggered');
          assert.equal(earlyUpdateCount, 1, 'Must abort directly on earlyExit without redundant fallback parse');
          assert.equal(customFormatTracker.isStale, true);
          return true;
        }
      );

      // 5. In decodeSync with custom errorFactory, it aborts earlyExit directly
      let syncUpdateCount = 0;
      const syncCustomTracker = new StalenessTracker({
        timeoutMs: -1,
        operationName: 'SyncCustomTracker',
        errorFactory: (ms, op, unit) =>
          new SaveCodecError(`Custom watchdog halted on ${unit}`, 'PARSE_FAILED'),
      });
      const origSyncUpdate = syncCustomTracker.update.bind(syncCustomTracker);
      syncCustomTracker.update = function(pos, now) {
        syncUpdateCount++;
        return origSyncUpdate(pos, now);
      };

      assert.throws(
        () => {
          RenpyPickleSaveCodec.decodeSync(infiniteLoopBuf, {
            fileName: 'test.save',
            options: { stalenessTracker: syncCustomTracker },
          });
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.equal(err.message, 'Custom watchdog halted on unit');
          assert.equal(syncUpdateCount, 1, 'Must abort directly on decodeSync earlyExit');
          assert.equal(syncCustomTracker.isStale, true);
          return true;
        }
      );

      // 6. When stalenessTimeoutMs is undefined, it does not fail with stalled error
      const validBuf = Buffer.from([0x80, 0x02, 0x7d, 0x2e]);
      const result = await RenpyPickleSaveCodec.decode(validBuf, {
        fileName: 'test.save',
        // No stalenessTimeoutMs provided -> no hardcoded 10s timeout enforced
      });
      assert.ok(result && result.$type === 'RenpySave');
    });

    it('throws typed SaveCodecError(PARSE_FAILED) on truncated pickle buffers without leaking RangeError', async () => {
      // 1. Truncated 4-byte int opcode (0x4a)
      const truncatedIntBuf = Buffer.from([0x80, 0x02, 0x4a, 0x01]);
      assert.throws(
        () => SandboxedPickleParser.parse(truncatedIntBuf),
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.ok(err.message.includes('Corrupted or truncated'));
          return true;
        }
      );

      // 2. Truncated frame header (0x95) in parseAsync
      const truncatedFrameBuf = Buffer.from([0x80, 0x04, 0x95, 0x01]);
      await assert.rejects(
        async () => {
          await SandboxedPickleParser.parseAsync(truncatedFrameBuf);
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          return true;
        }
      );

      // 3. Truncated frame header in scanRootsOffsets
      assert.throws(
        () => SandboxedPickleParser.scanRootsOffsets(truncatedFrameBuf),
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          return true;
        }
      );

      // 4. decodeSaveFile facade rejects with SaveCodecError(PARSE_FAILED)
      await assert.rejects(
        async () => {
          await YumeEngine.decodeSaveFile('renpy-pickle', truncatedIntBuf);
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          return true;
        }
      );
    });

    it('preserves Python 2 opcode parity by encoding strings with BINUNICODE (0x58) in Protocol 2 streams', () => {
      // serialize outputs Protocol 2 stream without Protocol 4 opcode 0x8c
      const serialized = SandboxedPickleParser.serialize([{ 'store.short': 'abc' }]);
      assert.equal(serialized[0], 0x80);
      assert.equal(serialized[1], 0x02);
      // Opcode 0x8c (SHORT_BINUNICODE) must NOT appear in protocol 2 stream
      assert.equal(serialized.indexOf(0x8c), -1);
      // Opcode 0x58 (BINUNICODE) must be used
      assert.notEqual(serialized.indexOf(0x58), -1);

      // Verify decodeSync parses it correctly
      const decodedSync = RenpyPickleSaveCodec.decodeSync(serialized);
      assert.equal(decodedSync['store.short'], 'abc');
    });

    it('supports decodeSync with cooperative cancellation', () => {
      const testBuf = SandboxedPickleParser.serialize([{ 'store.money': 500 }]);
      assert.throws(
        () => {
          RenpyPickleSaveCodec.decodeSync(testBuf, {
            options: { shouldCancel: () => true },
          });
        },
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.ok(err.message.includes('cancelled'));
          return true;
        }
      );
    });
  });
