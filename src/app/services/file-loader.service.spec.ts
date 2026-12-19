import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { of } from 'rxjs';
import { FileLoaderService } from './file-loader.service';
import { LocalStorageService } from './local-storage.service';
import { AuxAudioContextService } from './aux-audio-context.service';

describe('FileLoaderService sample-rate normalization', () => {
  let service: FileLoaderService;
  let decodedBuffers: AudioBuffer[];
  let httpGet: jest.Mock;
  let storageGet: jest.Mock;
  let storageSave: jest.Mock;
  let originalOffline: unknown;

  const makeBuffer = (sampleRate: number): AudioBuffer =>
    ({
      numberOfChannels: 2,
      length: sampleRate,
      duration: 1,
      sampleRate,
      getChannelData: () => new Float32Array(1),
      copyFromChannel: () => undefined,
      copyToChannel: () => undefined,
    }) as unknown as AudioBuffer;

  const context = (targetRate = 48000) => ({
    sampleRate: targetRate,
    decodeAudioData: jest.fn(async () => {
      const next = decodedBuffers.shift();
      if (!next) throw new Error('unexpected decode');
      return next;
    }),
  });

  beforeEach(() => {
    decodedBuffers = [makeBuffer(44100), makeBuffer(44100)];
    httpGet = jest.fn(() => of(new ArrayBuffer(8)));
    storageGet = jest.fn(async () => null);
    storageSave = jest.fn(async () => true);
    originalOffline = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = class {
      sampleRate: number;
      destination = {};
      constructor(_channels: number, _frames: number, sampleRate: number) {
        this.sampleRate = sampleRate;
      }
      createBufferSource() {
        return { buffer: null, connect: jest.fn(), start: jest.fn() };
      }
      async startRendering() {
        return makeBuffer(this.sampleRate);
      }
    };
    TestBed.configureTestingModule({
      providers: [
        FileLoaderService,
        { provide: HttpClient, useValue: { get: httpGet } },
        {
          provide: LocalStorageService,
          useValue: { getItem: storageGet, saveItem: storageSave },
        },
      ],
    });
    service = TestBed.inject(FileLoaderService);
  });

  afterEach(() => {
    (globalThis as any).OfflineAudioContext = originalOffline;
    jest.restoreAllMocks();
  });

  it('resamples cached audio to the engine context rate before caching it', async () => {
    storageGet.mockResolvedValueOnce({ data: new ArrayBuffer(8) });

    const result = await service.loadAudio('cached-url', context(48000) as any);

    expect(result.sampleRate).toBe(48000);
    expect(httpGet).not.toHaveBeenCalled();
    expect(service.getBuffer('cached-url')).toBe(result);
  });

  it('resamples network-loaded audio to the engine context rate', async () => {
    const result = await service.loadAudio('network-url', context(48000) as any);

    expect(result.sampleRate).toBe(48000);
    expect(httpGet).toHaveBeenCalledWith('network-url', {
      responseType: 'arraybuffer',
    });
    expect(storageSave).toHaveBeenCalled();
  });

  it('resamples to a 44.1 kHz context as well', async () => {
    decodedBuffers = [makeBuffer(48000)];

    const result = await service.loadAudio('forty-four', context(44100) as any);

    expect(result.sampleRate).toBe(44100);
  });

  it('uses the shared analysis context when no context is passed', async () => {
    const aux = TestBed.inject(AuxAudioContextService);
    const shared = context(48000);
    const spy = jest.spyOn(aux, 'analysisContext').mockReturnValue(shared as any);

    const result = await service.loadAudio('network-no-context');

    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.sampleRate).toBe(48000);
  });
});
