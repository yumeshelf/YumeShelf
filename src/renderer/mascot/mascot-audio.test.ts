import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMascotAudioPlayer } from './mascot-audio';

describe('createMascotAudioPlayer', () => {
  let originalAudio: typeof globalThis.Audio;
  let constructedInstances: Array<{
    src: string;
    preload: string;
    volume: number;
    currentTime: number;
    load: ReturnType<typeof vi.fn>;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
  }>;

  beforeEach(() => {
    originalAudio = globalThis.Audio;
    constructedInstances = [];
  });

  afterEach(() => {
    globalThis.Audio = originalAudio;
    vi.restoreAllMocks();
  });

  function installMockAudio(
    playImpl: () => Promise<void> = () => Promise.resolve(),
    pauseImpl: () => void = () => {}
  ) {
    const AudioMock = vi.fn().mockImplementation(function (src: string) {
      const instance = {
        src,
        preload: '',
        volume: 1,
        currentTime: 5,
        load: vi.fn(),
        play: vi.fn(playImpl),
        pause: vi.fn(pauseImpl),
      };
      constructedInstances.push(instance);
      return instance;
    });
    globalThis.Audio = AudioMock as unknown as typeof globalThis.Audio;
    return AudioMock;
  }

  it('plays squeaker and metal-pipe with normalized volume', () => {
    const AudioMock = installMockAudio();
    const player = createMascotAudioPlayer();

    player.play('squeaker', 40);
    expect(AudioMock).toHaveBeenCalledTimes(1);
    expect(constructedInstances[0].src).toContain('squeaker');
    expect(constructedInstances[0].volume).toBe(0.4);
    expect(constructedInstances[0].play).toHaveBeenCalledTimes(1);

    player.play('metal-pipe', 100);
    expect(AudioMock).toHaveBeenCalledTimes(2);
    expect(constructedInstances[0].pause).toHaveBeenCalledTimes(1);
    expect(constructedInstances[0].currentTime).toBe(0);
    expect(constructedInstances[1].src).toContain('metal-pipe');
    expect(constructedInstances[1].volume).toBe(1);
    expect(constructedInstances[1].play).toHaveBeenCalledTimes(1);
  });

  it('treats none and volume <= 0 as no-ops', () => {
    const AudioMock = installMockAudio();
    const player = createMascotAudioPlayer();

    player.play('none', 50);
    player.play('squeaker', 0);
    player.play('squeaker', -10);
    expect(AudioMock).not.toHaveBeenCalled();
  });

  it('stop() pauses and resets currentTime = 0 on active audio', () => {
    installMockAudio();
    const player = createMascotAudioPlayer();

    player.play('squeaker', 50);
    player.stop();
    expect(constructedInstances[0].pause).toHaveBeenCalledTimes(1);
    expect(constructedInstances[0].currentTime).toBe(0);
  });

  it('catches rejected play() promises and throwing Audio constructors/pause calls with sanitized warnings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installMockAudio(
      () => Promise.reject(new Error('Autoplay blocked at /Users/bob/app')),
      () => {
        throw new Error('Pause failed');
      }
    );

    const player = createMascotAudioPlayer();
    player.play('squeaker', 50);
    await Promise.resolve();
    await Promise.resolve();

    expect(warnSpy).toHaveBeenCalledWith(
      '[MascotAudioPlayer] Audio playback failed:',
      expect.objectContaining({
        soundKey: 'squeaker',
        volumePercent: 50,
        error: 'Autoplay blocked at <USER_DIR>/app',
      })
    );

    // stop() throwing pause should not throw
    expect(() => player.stop()).not.toThrow();

    // Throwing constructor
    globalThis.Audio = vi.fn().mockImplementation(function () {
      throw new Error('Audio ctor failed at /home/charlie/yume');
    }) as unknown as typeof globalThis.Audio;

    const throwingPlayer = createMascotAudioPlayer();
    expect(() => throwingPlayer.play('squeaker', 50)).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(
      '[MascotAudioPlayer] Failed to initialize audio element:',
      expect.objectContaining({
        soundKey: 'squeaker',
        volumePercent: 50,
        error: 'Audio ctor failed at <USER_DIR>/yume',
      })
    );
  });

  it('warmup() preloads audio elements and play() reuses cached instances without reconstructing', () => {
    const AudioMock = installMockAudio();
    const player = createMascotAudioPlayer();

    player.warmup?.();
    expect(AudioMock).toHaveBeenCalledTimes(2);
    expect(constructedInstances[0].preload).toBe('auto');
    expect(constructedInstances[0].load).toHaveBeenCalledTimes(1);
    expect(constructedInstances[1].preload).toBe('auto');
    expect(constructedInstances[1].load).toHaveBeenCalledTimes(1);

    player.play('squeaker', 30);
    player.play('squeaker', 60);
    expect(AudioMock).toHaveBeenCalledTimes(2);
    expect(constructedInstances[0].play).toHaveBeenCalledTimes(2);
    expect(constructedInstances[0].volume).toBe(0.6);
  });

  it('uses Web Audio API decoded AudioBuffer cache when AudioContext is available and stops active source cleanly', async () => {
    const origAudioContext = globalThis.AudioContext;
    const origFetch = globalThis.fetch;

    const createdSources: Array<{
      buffer: unknown;
      connect: ReturnType<typeof vi.fn>;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      onended: (() => void) | null;
    }> = [];
    const createdGains: Array<{
      gain: { value: number };
      connect: ReturnType<typeof vi.fn>;
    }> = [];
    const resumeMock = vi.fn().mockResolvedValue(undefined);
    const decodeMock = vi.fn().mockImplementation(async () => ({ duration: 0.2 }));

    globalThis.AudioContext = vi.fn().mockImplementation(function () {
      return {
        state: 'suspended',
        destination: { kind: 'dest' },
        resume: resumeMock,
        decodeAudioData: decodeMock,
        createBufferSource: vi.fn(() => {
          const src = {
            buffer: null,
            connect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
            disconnect: vi.fn(),
            onended: null,
          };
          createdSources.push(src);
          return src;
        }),
        createGain: vi.fn(() => {
          const gainNode = {
            gain: { value: 1 },
            connect: vi.fn(),
          };
          createdGains.push(gainNode);
          return gainNode;
        }),
      };
    }) as unknown as typeof globalThis.AudioContext;

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    }) as unknown as typeof globalThis.fetch;

    try {
      const AudioMock = installMockAudio();
      const player = createMascotAudioPlayer();

      player.warmup?.();
      await vi.waitFor(() => {
        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
        expect(decodeMock).toHaveBeenCalledTimes(2);
      });

      player.play('squeaker', 40);
      expect(AudioMock).not.toHaveBeenCalled();
      expect(resumeMock).toHaveBeenCalledTimes(1);
      expect(createdGains[0].gain.value).toBe(0.4);
      expect(createdSources[0].start).toHaveBeenCalledWith(0);

      player.stop();
      expect(createdSources[0].stop).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.AudioContext = origAudioContext;
      globalThis.fetch = origFetch;
    }
  });
});
