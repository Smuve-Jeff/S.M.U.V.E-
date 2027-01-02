import { TestBed } from '@angular/core/testing';
import {
  WhisperTranscriptionService,
  WHISPER_SAMPLE_RATE,
} from './whisper-transcription.service';
import { LoggingService } from './logging.service';
import { makeWavBlobFromChannels } from '../testing/mocks/wav-fixture';

describe('WhisperTranscriptionService.transcribeAudio', () => {
  let svc: WhisperTranscriptionService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        WhisperTranscriptionService,
        { provide: LoggingService, useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } },
      ],
    });
    svc = TestBed.inject(WhisperTranscriptionService);
  });

  it('chunks audio and builds cues offset by the timeline position', async () => {
    const calls: number[] = [];
    svc.modelLoader = async () => ({
      transcriber: async (audio: Float32Array) => {
        calls.push(audio.length);
        return { text: 'hello world' };
      },
    });
    // 35 seconds of audio -> one 30s chunk + one 5s chunk.
    const audio = new Float32Array(35 * WHISPER_SAMPLE_RATE).fill(0.1);
    const cues = await svc.transcribeAudio(audio, 100);
    expect(calls).toHaveLength(2);
    expect(cues).toHaveLength(2);
    expect(cues[0].start).toBe(100);
    expect(cues[0].text).toBe('hello world');
    expect(cues[1].start).toBe(130);
    expect(cues[1].end).toBeGreaterThan(cues[1].start);
  });

  it('skips empty transcripts and tiny trailing audio', async () => {
    svc.modelLoader = async () => ({
      transcriber: async () => ({ text: '   ' }),
    });
    const audio = new Float32Array(WHISPER_SAMPLE_RATE * 2).fill(0.1);
    await expect(svc.transcribeAudio(audio)).resolves.toEqual([]);
  });

  it('honours abort between chunks', async () => {
    svc.modelLoader = async () => ({
      transcriber: async () => ({ text: 'speech' }),
    });
    const controller = new AbortController();
    controller.abort();
    const audio = new Float32Array(WHISPER_SAMPLE_RATE * 31).fill(0.1);
    await expect(
      svc.transcribeAudio(audio, 0, { signal: controller.signal }),
    ).rejects.toThrow(/cancelled/i);
  });

  it('transcribes a readable WAV in bounded 30s windows without decoding', async () => {
    const frames = 32 * 8000;
    const samples = new Array<number>(frames).fill(0.1);
    const wav = makeWavBlobFromChannels([samples], 8000);
    const calls: number[] = [];
    const progress: string[] = [];
    const decodeAudioData = jest.fn();
    const audioContext = jest.fn();
    const offlineContext = jest.fn();
    const previousAudio = (globalThis as any).AudioContext;
    const previousOffline = (globalThis as any).OfflineAudioContext;
    (globalThis as any).AudioContext = class {
      constructor() {
        audioContext();
      }
      decodeAudioData = decodeAudioData;
      close = jest.fn(async () => undefined);
    };
    (globalThis as any).OfflineAudioContext = offlineContext;
    svc.modelLoader = async () => ({
      transcriber: async (audio: Float32Array) => {
        calls.push(audio.length);
        return { text: 'bounded speech' };
      },
    });

    try {
      const cues = await svc.transcribeBlob(wav, 100, {
        onProgress: (message) => progress.push(message),
      });

      // 32 s at 8 kHz -> one 30 s window and one 2 s window, both 16 kHz.
      expect(calls).toEqual([480000, 32000]);
      expect(cues).toHaveLength(2);
      expect(cues[0].start).toBe(100);
      expect(cues[1].start).toBe(130);
      expect(cues[0].text).toBe('bounded speech');
      expect(progress).toEqual(['TRANSCRIBING 100S…', 'TRANSCRIBING 130S…']);
      expect(decodeAudioData).not.toHaveBeenCalled();
      expect(audioContext).not.toHaveBeenCalled();
      expect(offlineContext).not.toHaveBeenCalled();
    } finally {
      (globalThis as any).AudioContext = previousAudio;
      (globalThis as any).OfflineAudioContext = previousOffline;
    }
  });

  it('falls back to full decode for an unreadable blob', async () => {
    const wav = {
      size: 8,
      slice: () => wav,
      arrayBuffer: async () => new ArrayBuffer(8),
    } as unknown as Blob;
    const decode = jest
      .spyOn(svc, 'decodeToMono16k')
      .mockResolvedValue(new Float32Array(WHISPER_SAMPLE_RATE));
    svc.modelLoader = async () => ({
      transcriber: async () => ({ text: 'fallback speech' }),
    });

    const cues = await svc.transcribeBlob(wav, 5);

    expect(decode).toHaveBeenCalledWith(wav);
    expect(cues).toHaveLength(1);
    expect(cues[0].start).toBe(5);
    expect(cues[0].text).toBe('fallback speech');
  });
});
