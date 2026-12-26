/// <reference types="node" />
import { EventEmitter } from 'node:events';
import type { ActivationArguments, NativeImage, NotificationConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  createSystemNotificationService,
  type SystemNotificationConstructorLike,
  type SystemNotificationInstanceLike,
} from './system-notifications';

class FakeNotification extends EventEmitter implements SystemNotificationInstanceLike {
  static instances: FakeNotification[] = [];
  static supported = true;
  static activationHandler: ((details: ActivationArguments) => void) | null = null;
  static showError: unknown = null;

  readonly options: NotificationConstructorOptions;
  readonly showSpy = vi.fn(() => {
    if (FakeNotification.showError !== null) {
      throw FakeNotification.showError;
    }
  });
  readonly closeSpy = vi.fn();

  constructor(options: NotificationConstructorOptions = {}) {
    super();
    this.options = options;
    FakeNotification.instances.push(this);
  }

  static reset(): void {
    FakeNotification.instances = [];
    FakeNotification.supported = true;
    FakeNotification.activationHandler = null;
    FakeNotification.showError = null;
  }

  static isSupported(): boolean {
    return FakeNotification.supported;
  }

  static handleActivation(callback: (details: ActivationArguments) => void): void {
    FakeNotification.activationHandler = callback;
  }

  show(): void {
    this.showSpy();
  }

  close(): void {
    this.closeSpy();
  }
}

function makeFakeConstructor(): SystemNotificationConstructorLike {
  return FakeNotification as unknown as SystemNotificationConstructorLike;
}

describe('SystemNotificationService', () => {
  it('returns unsupported when Notification.isSupported() is false', () => {
    FakeNotification.reset();
    FakeNotification.supported = false;

    const service = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
    });

    const outcome = service.show({ title: 'Title', body: 'Body' });
    expect(outcome).toEqual({ shown: false, reason: 'unsupported' });
    expect(FakeNotification.instances).toHaveLength(0);
    expect(service.getActiveCount()).toBe(0);
  });

  it('suppresses notification when window is focused unless suppressIfFocused is false', () => {
    FakeNotification.reset();
    const service = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
      isWindowFocused: () => true,
    });

    expect(service.show({ title: 'Title', body: 'Body' })).toEqual({
      shown: false,
      reason: 'suppressed-focused',
    });
    expect(FakeNotification.instances).toHaveLength(0);

    expect(service.show({ title: 'Title', body: 'Body', suppressIfFocused: false })).toEqual({
      shown: true,
    });
    expect(FakeNotification.instances).toHaveLength(1);
    expect(service.getActiveCount()).toBe(1);
  });

  it('rejects blank or whitespace-only title or body with empty-content', () => {
    FakeNotification.reset();
    const service = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
    });

    expect(service.show({ title: '', body: 'Body' })).toEqual({
      shown: false,
      reason: 'empty-content',
    });
    expect(service.show({ title: '   ', body: 'Body' })).toEqual({
      shown: false,
      reason: 'empty-content',
    });
    expect(service.show({ title: 'Title', body: '  \n\t  ' })).toEqual({
      shown: false,
      reason: 'empty-content',
    });
    expect(FakeNotification.instances).toHaveLength(0);
  });

  it('retains active Notification references until click, close, failed, or dispose', () => {
    FakeNotification.reset();
    const service = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
    });

    expect(service.show({ title: 'A', body: 'Body A' })).toEqual({ shown: true });
    expect(service.show({ title: 'B', body: 'Body B' })).toEqual({ shown: true });
    expect(service.show({ title: 'C', body: 'Body C' })).toEqual({ shown: true });
    expect(service.getActiveCount()).toBe(3);

    FakeNotification.instances[0].emit('click');
    expect(service.getActiveCount()).toBe(2);

    FakeNotification.instances[1].emit('close');
    expect(service.getActiveCount()).toBe(1);

    FakeNotification.instances[2].emit('failed');
    expect(service.getActiveCount()).toBe(0);

    expect(service.show({ title: 'D', body: 'Body D' })).toEqual({ shown: true });
    expect(service.getActiveCount()).toBe(1);

    service.dispose();
    expect(service.getActiveCount()).toBe(0);
    expect(service.show({ title: 'E', body: 'Body E' })).toEqual({
      shown: false,
      reason: 'disposed',
    });
  });

  it('registers Notification.handleActivation on win32 and invokes fallback on Action Center click after close', () => {
    FakeNotification.reset();
    const onActivateFallback = vi.fn();
    const onClick = vi.fn();
    let currentTime = 1000;

    const service = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
      now: () => currentTime,
      onActivateFallback,
    });

    expect(FakeNotification.activationHandler).toBeTypeOf('function');
    expect(service.show({ title: 'Updated', body: 'Click to open', onClick })).toEqual({
      shown: true,
    });
    expect(service.getActiveCount()).toBe(1);

    // Windows emits close when banner times out into Notification Center
    FakeNotification.instances[0].emit('close');
    expect(service.getActiveCount()).toBe(0);

    // Non-click activation type is ignored
    FakeNotification.activationHandler?.({ type: 'action', arguments: '', actionIndex: 0 });
    expect(onActivateFallback).not.toHaveBeenCalled();

    // User clicks from Notification Center
    const clickDetails: ActivationArguments = { type: 'click', arguments: '' };
    FakeNotification.activationHandler?.(clickDetails);
    expect(onActivateFallback).toHaveBeenCalledTimes(1);
    expect(onActivateFallback).toHaveBeenCalledWith(clickDetails);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('deduplicates activation bidirectionally for both click -> handleActivation and handleActivation -> click', () => {
    // Order 1: click -> handleActivation
    FakeNotification.reset();
    const onClick1 = vi.fn();
    const onFallback1 = vi.fn();
    let now1 = 100;

    const service1 = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
      now: () => now1,
      onActivateFallback: onFallback1,
    });

    service1.show({ title: 'T1', body: 'B1', onClick: onClick1 });
    FakeNotification.instances[0].emit('click');
    now1 = 500;
    FakeNotification.activationHandler?.({ type: 'click', arguments: '' });

    expect(onClick1).toHaveBeenCalledTimes(1);
    expect(onFallback1).not.toHaveBeenCalled();

    // Outside dedup window (> 1500ms) allows subsequent activation
    now1 = 1700;
    FakeNotification.activationHandler?.({ type: 'click', arguments: '' });
    expect(onFallback1).toHaveBeenCalledTimes(1);

    // Order 2: handleActivation -> click
    FakeNotification.reset();
    const onClick2 = vi.fn();
    const onFallback2 = vi.fn();
    let now2 = 0;

    const service2 = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
      now: () => now2,
      onActivateFallback: onFallback2,
    });

    service2.show({ title: 'T2', body: 'B2', onClick: onClick2 });
    FakeNotification.activationHandler?.({ type: 'click', arguments: '' });
    now2 = 200;
    FakeNotification.instances[0].emit('click');

    expect(onFallback2).toHaveBeenCalledTimes(1);
    expect(onClick2).not.toHaveBeenCalled();
    expect(service2.getActiveCount()).toBe(0);
  });

  it('does not register handleActivation on non-win32 platforms and ignores late activations after dispose', () => {
    FakeNotification.reset();
    const onActivateFallback = vi.fn();
    createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'darwin',
      onActivateFallback,
    });
    expect(FakeNotification.activationHandler).toBeNull();

    FakeNotification.reset();
    const onFallbackWin = vi.fn();
    const onClickWin = vi.fn();
    const winService = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
      onActivateFallback: onFallbackWin,
    });
    winService.show({ title: 'T', body: 'B', onClick: onClickWin });
    const inst = FakeNotification.instances[0];
    winService.dispose();

    FakeNotification.activationHandler?.({ type: 'click', arguments: '' });
    inst.emit('click');
    expect(onFallbackWin).not.toHaveBeenCalled();
    expect(onClickWin).not.toHaveBeenCalled();
  });

  it('resolves icons via 128x128 resize seam, omits on darwin/empty/error, and logs sanitized warning on throw', () => {
    FakeNotification.reset();
    const resizedImg = { isEmpty: () => false } as unknown as NativeImage;
    const resizeSpy = vi.fn(() => resizedImg);
    const fakeNativeImage = {
      createFromPath: vi.fn((p: string) => {
        if (p.includes('empty')) {
          return { isEmpty: () => true, resize: resizeSpy };
        }
        if (p.includes('throw')) {
          throw new Error('Failed to load C:\\Users\\alice\\icon.png');
        }
        return { isEmpty: () => false, resize: resizeSpy };
      }),
    };
    const logger = vi.fn();

    // win32 valid icon -> resized 128x128
    const winService = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
      nativeImage: fakeNativeImage,
      logger,
    });
    winService.show({ title: 'T', body: 'B', iconPath: 'C:\\Users\\alice\\app.asar\\icon.png' });
    expect(resizeSpy).toHaveBeenCalledWith({ width: 128, height: 128 });
    expect(FakeNotification.instances[0].options.icon).toBe(resizedImg);

    // empty icon -> omitted
    winService.show({ title: 'T', body: 'B', iconPath: 'empty.png' });
    expect('icon' in FakeNotification.instances[1].options).toBe(false);

    // throwing icon -> omitted + sanitized warning
    winService.show({ title: 'T', body: 'B', iconPath: 'C:\\Users\\alice\\throw.png' });
    expect('icon' in FakeNotification.instances[2].options).toBe(false);
    expect(logger).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.mock.calls[0])).not.toContain('alice');
    expect(JSON.stringify(logger.mock.calls[0])).toContain('<USER_DIR>');

    // darwin -> icon omitted without calling nativeImage
    fakeNativeImage.createFromPath.mockClear();
    const macService = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'darwin',
      nativeImage: fakeNativeImage,
    });
    macService.show({ title: 'T', body: 'B', iconPath: '/Applications/YumeShelf.app/icon.png' });
    expect(fakeNativeImage.createFromPath).not.toHaveBeenCalled();
    expect('icon' in FakeNotification.instances[3].options).toBe(false);
  });

  it('isolates click callback errors and synchronous show() throws with active count 0 and sanitized cause chain', () => {
    FakeNotification.reset();
    const logger = vi.fn();
    const service = createSystemNotificationService({
      Notification: makeFakeConstructor(),
      platform: 'win32',
      logger,
    });

    const clickErr = new Error('Click failed in /home/alice/app', {
      cause: new Error('Inner cause C:\\Users\\alice\\data'),
    });
    service.show({
      title: 'T',
      body: 'B',
      onClick: () => {
        throw clickErr;
      },
    });
    expect(() => FakeNotification.instances[0].emit('click')).not.toThrow();
    expect(service.getActiveCount()).toBe(0);
    expect(logger).toHaveBeenCalledTimes(1);
    const clickLog = JSON.stringify(logger.mock.calls[0]);
    expect(clickLog).not.toContain('alice');
    expect(clickLog).toContain('<USER_DIR>');
    expect(clickLog).toContain('Inner cause');

    // Synchronous show() throw removes instance from active set and returns show-failed
    logger.mockClear();
    FakeNotification.showError = new Error('Toast error C:\\Users\\alice\\toast', {
      cause: new Error('Root cause /Users/alice/notif'),
    });
    const outcome = service.show({ title: 'T2', body: 'B2' });
    expect(outcome).toEqual({ shown: false, reason: 'show-failed' });
    expect(service.getActiveCount()).toBe(0);
    expect(logger).toHaveBeenCalledTimes(1);
    const showLog = JSON.stringify(logger.mock.calls[0]);
    expect(showLog).not.toContain('alice');
    expect(showLog).toContain('<USER_DIR>');
    expect(showLog).toContain('Root cause');
  });
});
