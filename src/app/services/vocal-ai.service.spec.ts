import { TestBed } from '@angular/core/testing';
import {
  analyzeVocalBlob,
  analyzeVocalBuffer,
  VocalAiService,
} from './vocal-ai.service';
import { AiService } from './ai.service';
import { LoggingService } from './logging.service';
import { AuxAudioContextService } from './aux-audio-context.service';
import { makeWavBlobFromChannels } from '../testing/mocks/wav-fixture';

function fakeBuffer(samples: number[], sampleRate = 44100): AudioBuffer {
  const data = new Float32Array(samples);
  return {
    getChannelData: () => data,
    duration: samples.length / sampleRate,
    sampleRate,
    numberOfChannels: 1,
  } as unknown as AudioBuffer;
}

describe('analyzeVocalBuffer', () => {
  it('measures peak, RMS, crest, silence and clipping from raw samples', () => {
    const analysis = analyzeVocalBuffer(
      fakeBuffer([0, 0, 1, -1, 0.5, -0.5, 0, 0]),
    );

    expect(analysis.peakDb).toBe(0);
    expect(analysis.clippedSamples).toBe(2);
    expect(analysis.rmsDb).toBeLessThan(0);
    expect(analysis.crestDb).toBeGreaterThan(0);
    expect(analysis.silentRatio).toBeGreaterThan(0);
    expect(analysis.channels).toBe(1);
    expect(analysis.sampleRate).toBe(44100);
  });

  it('reports a fully silent take as silent with a floor peak', () => {
    const analysis = analyzeVocalBuffer(fakeBuffer(new Array(100).fill(0)));

    expect(analysis.silentRatio).toBe(1);
    expect(analysis.peakDb).toBe(-120);
    expect(analysis.clippedSamples).toBe(0);
  });

  it('floors the dB reading for a near-silent signal', () => {
    const analysis = analyzeVocalBuffer(fakeBuffer([1e-8, -1e-8, 1e-8, -1e-8]));

    expect(analysis.peakDb).toBeLessThan(-100);
    expect(Number.isFinite(analysis.crestDb)).toBe(true);
  });
});

describe('analyzeVocalBlob', () => {
  it('measures a WAV take from bounded reads with the same features', async () => {
    const blob = makeWavBlobFromChannels(
      [[0, 0, 0.5, -0.5, 1, -1, 0, 0]],
      8,
    );

    const analysis = await analyzeVocalBlob(blob);

    expect(analysis).toBeTruthy();
    expect(analysis!.durationSeconds).toBe(1);
    expect(analysis!.sampleRate).toBe(8);
    expect(analysis!.channels).toBe(1);
    expect(analysis!.clippedSamples).toBe(2);
    expect(analysis!.silentRatio).toBe(0.5);
    expect(Number.isFinite(analysis!.rmsDb)).toBe(true);
  });

  it('returns null for an unreadable blob so the decode fallback runs', async () => {
    expect(await analyzeVocalBlob(new Blob([new Uint8Array([1])]))).toBeNull();
  });
});

describe('VocalAiService bounded analysis', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('describes a WAV take without decoding it', async () => {
    const generateAiResponse = jest.fn().mockResolvedValue('advice');
    const analysisContext = jest.fn();
    await TestBed.configureTestingModule({
      providers: [
        {
          provide: AiService,
          useValue: {
            generateAiResponse,
            sanitizePersonaText: jest.fn(),
          },
        },
        {
          provide: LoggingService,
          useValue: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
        },
        {
          provide: AuxAudioContextService,
          useValue: { analysisContext },
        },
      ],
    }).compileComponents();
    const service = TestBed.inject(VocalAiService);

    await service.analyzeVocalPerformance(
      makeWavBlobFromChannels([[0, 0, 0.5, -0.5, 1, -1, 0, 0]], 8),
    );

    expect(analysisContext).not.toHaveBeenCalled();
    expect(generateAiResponse).toHaveBeenCalledTimes(1);
    const prompt = generateAiResponse.mock.calls[0][0] as string;
    expect(prompt).toContain('duration 1s');
    expect(prompt).toContain('silence 50.0%');
    expect(prompt).toContain('clipped samples 2');
    expect(prompt).toContain('1ch @ 8 Hz');
    expect(service.currentAdvice()).toBe('advice');
  });
});
