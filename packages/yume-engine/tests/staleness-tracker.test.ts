  import { describe, it } from 'node:test';
  import * as assert from 'node:assert/strict';
  import {
    SaveCodecError,
    StalenessTracker,
    StalenessError,
  } from '../dist/index.js';

  describe('StalenessTracker Reusable Utility (@yumeshelf/engine)', () => {
    it('initializes with default options or number', () => {
      const tracker1 = new StalenessTracker();
      assert.equal(tracker1.isEnabled, false);
      assert.equal(tracker1.timeoutMs, undefined);
      assert.equal(tracker1.operationName, 'Operation');
      assert.equal(tracker1.lastPos, 0);

      const tracker2 = new StalenessTracker(5000);
      assert.equal(tracker2.isEnabled, true);
      assert.equal(tracker2.timeoutMs, 5000);
      assert.equal(tracker2.operationName, 'Operation');

      const tracker3 = new StalenessTracker({ timeoutMs: 10000, operationName: 'Pickle parser' });
      assert.equal(tracker3.isEnabled, true);
      assert.equal(tracker3.timeoutMs, 10000);
      assert.equal(tracker3.operationName, 'Pickle parser');
    });

    it('advances position and updates timestamp on positive progress', () => {
      const tracker = new StalenessTracker({ timeoutMs: 5000 });
      const initialTime = tracker.lastTime;
      tracker.update(100, initialTime + 1000);
      assert.equal(tracker.lastPos, 100);
      assert.equal(tracker.lastTime, initialTime + 1000);

      tracker.update(200, initialTime + 2000);
      assert.equal(tracker.lastPos, 200);
      assert.equal(tracker.lastTime, initialTime + 2000);
    });

    it('throws StalenessError when progress stalls beyond timeoutMs', () => {
      const tracker = new StalenessTracker({ timeoutMs: 2000, operationName: 'Save codec' });
      const baseTime = 10000;
      tracker.reset(50, baseTime);

      // Same position, within timeout -> no throw
      tracker.update(50, baseTime + 1500);

      // Same position, exceeds timeout -> throws
      assert.throws(
        () => tracker.update(50, baseTime + 2500),
        (err: any) => {
          assert.ok(err instanceof StalenessError);
          assert.equal(err.name, 'StalenessError');
          assert.ok(err.message.includes('Save codec stalled'));
          assert.ok(err.message.includes('2s'));
          return true;
        }
      );
    });

    it('triggers immediately when timeoutMs <= 0 and no progress is made even in the same millisecond', () => {
      const tracker = new StalenessTracker({ timeoutMs: 0 });
      assert.throws(
        () => tracker.update(0, tracker.lastTime),
        (err: any) => {
          assert.ok(err instanceof StalenessError);
          assert.equal(err.name, 'StalenessError');
          assert.ok(err.message.includes('stalled (no unit progress detected)'));
          return true;
        }
      );
    });

    it('supports custom unit option in StalenessTrackerOptions', () => {
      const tracker = new StalenessTracker({
        timeoutMs: 1000,
        operationName: 'RecordProcessor',
        unit: 'records',
      });
      assert.equal(tracker.unit, 'records');
      assert.throws(
        () => tracker.update(0, tracker.lastTime + 1500),
        (err: any) => {
          assert.ok(err instanceof StalenessError);
          assert.equal(err.name, 'StalenessError');
          assert.ok(err.message.includes('RecordProcessor stalled (no records progress for 1s)'));
          return true;
        }
      );
    });

    it('does not throw when disabled (timeoutMs undefined)', () => {
      const tracker = new StalenessTracker();
      tracker.update(0, tracker.lastTime + 999999);
      assert.equal(tracker.lastPos, 0);
    });

    it('supports custom formatErrorMessage callback', () => {
      const tracker = new StalenessTracker({
        timeoutMs: 1000,
        operationName: 'CustomOp',
        formatErrorMessage: (timeout, op) => `Custom error: ${op} timed out after ${timeout}ms`,
      });
      assert.throws(
        () => tracker.update(0, tracker.lastTime + 2000),
        (err: any) => {
          assert.ok(err instanceof StalenessError);
          assert.equal(err.name, 'StalenessError');
          assert.equal(err.message, 'Custom error: CustomOp timed out after 1000ms');
          return true;
        }
      );
    });

    it('supports custom errorFactory callback to throw domain-specific errors', () => {
      const tracker = new StalenessTracker({
        timeoutMs: 1000,
        operationName: 'Pickle parser',
        unit: 'item',
        errorFactory: (timeoutMs, operationName, unit) =>
          new SaveCodecError(
            `Custom error: ${operationName} stalled on ${unit} (${timeoutMs}ms)`,
            'PARSE_FAILED'
          ),
      });
      assert.throws(
        () => tracker.update(0, tracker.lastTime + 2000),
        (err: any) => {
          assert.ok(err instanceof SaveCodecError);
          assert.equal(err.code, 'PARSE_FAILED');
          assert.equal(err.message, 'Custom error: Pickle parser stalled on item (1000ms)');
          return true;
        }
      );
    });

    it('tracks isStale state and clears on reset', () => {
      const tracker = new StalenessTracker({ timeoutMs: 1000 });
      assert.equal(tracker.isStale, false);

      tracker.update(10, 1000);
      assert.equal(tracker.isStale, false);

      assert.throws(() => tracker.update(10, 3000));
      assert.equal(tracker.isStale, true);

      tracker.reset(0, 4000);
      assert.equal(tracker.isStale, false);
    });

    it('passes unit to formatErrorMessage callback', () => {
      const tracker = new StalenessTracker({
        timeoutMs: 1000,
        operationName: 'BatchWorker',
        unit: 'frames',
        formatErrorMessage: (timeoutMs, operationName, unit) =>
          `Halt: ${operationName} stalled on ${unit} (${timeoutMs}ms)`,
      });
      assert.throws(
        () => tracker.update(0, tracker.lastTime + 1500),
        (err: any) => {
          assert.ok(err instanceof StalenessError);
          assert.equal(err.message, 'Halt: BatchWorker stalled on frames (1000ms)');
          return true;
        }
      );
    });

    it('exports StalenessTracker, StalenessError, and defaultStalenessErrorMessage as runtime values from types entrypoint', async () => {
      const typesModule = await import('../dist/types.js');
      assert.equal(typeof typesModule.StalenessTracker, 'function');
      assert.equal(typeof typesModule.StalenessError, 'function');
      assert.equal(typeof typesModule.defaultStalenessErrorMessage, 'function');
      assert.equal(typeof typesModule.SaveCodecError, 'function');

      const instantiatedFromTypes = new typesModule.StalenessTracker({ timeoutMs: 500 });
      assert.equal(instantiatedFromTypes.timeoutMs, 500);
      assert.equal(instantiatedFromTypes.isStale, false);
    });

    it('resets progress position and timestamp', () => {
      const tracker = new StalenessTracker(5000);
      tracker.update(500, 12345);
      assert.equal(tracker.lastPos, 500);
      assert.equal(tracker.lastTime, 12345);

      tracker.reset(0, 50000);
      assert.equal(tracker.lastPos, 0);
      assert.equal(tracker.lastTime, 50000);
    });
  });
