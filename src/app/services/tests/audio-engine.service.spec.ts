import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AudioEngineService } from '../audio-engine.service';
import { AutomationLaneGuardService } from '../automation-lane-guard.service';
import type { AutomationLane } from '../../studio/automation.service';
import { StemSeparationService } from '../stem-separation.service';
import { StudioRecordingEngineService } from '../../studio/studio-recording-engine.service';
import {
  AUX_BUS_COUNT_STORAGE_KEY,
  AUX_BUS_EFFECTS_STORAGE_KEY,
  DEFAULT_AUX_BUS_EFFECTS,
} from '../../utils/aux-bus-effects.util';

describe('AudioEngineService', () => {
  let service: AudioEngineService;
  let mockAudioContext: any;
  let compressorNode: any;

  beforeEach(() => {
    const createMockNode = () => ({
      gain: {
        value: 0,
        setTargetAtTime: jest.fn(),
        setValueAtTime: jest.fn(),
        cancelScheduledValues: jest.fn(),
        linearRampToValueAtTime: jest.fn(),
        exponentialRampToValueAtTime: jest.fn(),
      },
      delayTime: { value: 0, setTargetAtTime: jest.fn() },
      frequency: {
        value: 0,
        setTargetAtTime: jest.fn(),
        setValueAtTime: jest.fn(),
      },
      pan: { value: 0, setValueAtTime: jest.fn(), setTargetAtTime: jest.fn() },
      Q: { value: 0, setValueAtTime: jest.fn() },
      threshold: {
        value: 0,
        setTargetAtTime: jest.fn(),
        setValueAtTime: jest.fn(),
      },
      ratio: {
        value: 0,
        setTargetAtTime: jest.fn(),
        setValueAtTime: jest.fn(),
      },
      attack: {
        value: 0,
        setTargetAtTime: jest.fn(),
        setValueAtTime: jest.fn(),
      },
      release: {
        value: 0,
        setTargetAtTime: jest.fn(),
        setValueAtTime: jest.fn(),
      },
      playbackRate: {
        value: 1,
        setTargetAtTime: jest.fn(),
        cancelScheduledValues: jest.fn(),
        setValueAtTime: jest.fn(),
      },
      knee: { value: 0 },
      curve: null,
      oversample: 'none',
      connect: jest.fn().mockImplementation(() => createMockNode()),
      disconnect: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
      type: 'lowpass',
      frequencyBinCount: 1024,
      setPeriodicWave: jest.fn(),
    });

    compressorNode = createMockNode();

    mockAudioContext = {
      createGain: jest.fn().mockImplementation(createMockNode),
      createOscillator: jest.fn().mockImplementation(createMockNode),
      createPeriodicWave: jest.fn().mockReturnValue({}),
      createDynamicsCompressor: jest.fn().mockReturnValue(compressorNode),
      createDelay: jest.fn().mockImplementation(createMockNode),
      createBiquadFilter: jest.fn().mockImplementation(createMockNode),
      createAnalyser: jest.fn().mockImplementation(createMockNode),
      createConvolver: jest.fn().mockImplementation(createMockNode),
      createStereoPanner: jest.fn().mockImplementation(createMockNode),
      createChannelSplitter: jest.fn().mockImplementation(createMockNode),
      createChannelMerger: jest.fn().mockImplementation(createMockNode),
      createWaveShaper: jest.fn().mockImplementation(createMockNode),
      createBufferSource: jest.fn().mockImplementation(createMockNode),
      createBuffer: jest.fn().mockReturnValue({
        getChannelData: jest.fn().mockReturnValue(new Float32Array(100)),
        numberOfChannels: 2,
        length: 100,
        sampleRate: 44100,
      }),
      createMediaStreamDestination: jest.fn().mockReturnValue({
        stream: {},
        connect: jest.fn(),
      }),
      destination: {},
      currentTime: 0,
      sampleRate: 44100,
      state: 'suspended',
      resume: jest.fn().mockResolvedValue(undefined),
    };

    (window as any).AudioContext = jest
      .fn()
      .mockImplementation(() => mockAudioContext);

    TestBed.configureTestingModule({
      providers: [
        AudioEngineService,
        {
          provide: StemSeparationService,
          useValue: {
            isRecording: signal(false),
          },
        },
        {
          provide: StudioRecordingEngineService,
          useValue: {
            isRecording: signal(false),
            pendingMidi: [],
            startRecording: jest.fn(),
            stopRecording: jest.fn(),
          },
        },
      ],
    });
    service = TestBed.inject(AudioEngineService);
    mockAudioContext.createOscillator.mockClear();
    mockAudioContext.createGain.mockClear();
    mockAudioContext.createBiquadFilter.mockClear();
    mockAudioContext.createStereoPanner.mockClear();
    mockAudioContext.createBufferSource.mockClear();
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('should resume context on start', () => {
    service.start();
    expect(mockAudioContext.resume).toHaveBeenCalled();
  });

  it('retries a pre-gesture pending resume when a user gesture arrives', async () => {
    mockAudioContext.state = 'suspended';
    mockAudioContext.resume.mockClear();
    let settleFirst!: () => void;
    const pending = new Promise<void>((resolve) => { settleFirst = resolve; });
    mockAudioContext.resume.mockReturnValueOnce(pending);
    const original = Object.getOwnPropertyDescriptor(navigator, 'userActivation');

    try {
      const first = service.resume();
      expect(mockAudioContext.resume).toHaveBeenCalledTimes(1);

      Object.defineProperty(navigator, 'userActivation', {
        configurable: true,
        value: { isActive: true, hasBeenActive: true },
      });
      mockAudioContext.resume.mockImplementationOnce(async () => {
        mockAudioContext.state = 'running';
      });

      await service.resume();
      expect(mockAudioContext.resume).toHaveBeenCalledTimes(2);
      expect(mockAudioContext.state).toBe('running');

      settleFirst();
      await first;
    } finally {
      if (original) Object.defineProperty(navigator, 'userActivation', original);
      else delete (navigator as any).userActivation;
      mockAudioContext.state = 'suspended';
    }
  });

  it('should configure compressor correctly', () => {
    service.configureCompressor({ threshold: -20, ratio: 4 });
    expect(compressorNode.threshold.setTargetAtTime).toHaveBeenCalledWith(
      -20,
      0,
      0.01
    );
  });

  it('should read back the last configured compressor threshold and ratio', () => {
    service.configureCompressor({ threshold: -22, ratio: 5 });
    expect(service.getCompressorSettings()).toEqual({ threshold: -22, ratio: 5 });

    service.configureCompressor({ ratio: 7 });
    expect(service.getCompressorSettings()).toEqual({ threshold: -22, ratio: 7 });
  });

  it('should initialize deck filters fully open', () => {
    const deckA = service.getDeck('A');
    const deckB = service.getDeck('B');
    expect(deckA.filter.frequency.value).toBe(20000);
    expect(deckB.filter.frequency.value).toBe(20000);
  });

  function activeLane(targetId: string, parameter: string): AutomationLane {
    return {
      id: `${targetId}:${parameter}`,
      target: { trackId: targetId, parameter },
      points: [{ time: 0, value: 0.5 }],
      enabled: true,
      interpolation: 'linear',
      modulationDepth: 0,
    };
  }

  it('blocks static master writes while a master lane owns the parameter', () => {
    const guard = TestBed.inject(AutomationLaneGuardService);
    guard.registerSource(() => [
      activeLane('master', 'volume'),
      activeLane('master', 'makeup'),
      activeLane('master', 'limiterThreshold'),
      activeLane('master', 'compressorRatio'),
      activeLane('master', 'lowShelf'),
      activeLane('master', 'filterHz'),
    ]);

    const volumeBefore = service.masterGainValue();
    service.setMasterOutputLevel(0.25);
    expect(service.masterGainValue()).toBe(volumeBefore);

    service.setMasterMakeupDb(3);
    expect(service.getMasterMakeupDb()).toBe(0);

    const limiterBefore = service.getMasteringTargets().truePeak;
    service.setMasterLimiterThreshold(-3);
    expect(service.getMasteringTargets().truePeak).toBe(limiterBefore);

    const ratioBefore = service.getCompressorSettings().ratio;
    service.setMasterCompressorRatio(8);
    expect(service.getCompressorSettings().ratio).toBe(ratioBefore);

    service.setMasterToneEq({ lowShelfDb: 6 });
    expect(service.getMasterToneEq().lowShelfDb).toBe(0);

    const filter = (service as any).masterEQ.frequency.setTargetAtTime as jest.Mock;
    filter.mockClear();
    service.setMasterFilterHz(500);
    expect(filter).not.toHaveBeenCalled();

    guard.withoutGuard(() => {
      service.setMasterOutputLevel(0.25);
      service.setMasterToneEq({ lowShelfDb: 6 });
      service.setMasterFilterHz(500);
    });
    expect(service.masterGainValue()).toBe(0.25);
    expect(service.getMasterToneEq().lowShelfDb).toBe(6);
    expect(filter).toHaveBeenCalledWith(500, mockAudioContext.currentTime, 0.05);
  });

  it('blocks static aux return writes while an aux lane owns it', () => {
    const guard = TestBed.inject(AutomationLaneGuardService);
    guard.registerSource(() => [
      activeLane('aux:reverb', 'volume'),
      activeLane('aux:echo', 'volume'),
    ]);
    const reverb = (service as any).reverbWet.gain.setTargetAtTime as jest.Mock;
    const echo = (service as any).echoWet.gain.setTargetAtTime as jest.Mock;
    reverb.mockClear();
    echo.mockClear();

    service.setMasterReverbWet(0.4);
    service.setMasterEchoWet(0.6);
    expect(reverb).not.toHaveBeenCalled();
    expect(echo).not.toHaveBeenCalled();

    guard.withoutGuard(() => {
      service.setMasterReverbWet(0.4);
      service.setMasterEchoWet(0.6);
    });
    expect(reverb).toHaveBeenCalledWith(0.4, mockAudioContext.currentTime, 0.05);
    expect(echo).toHaveBeenCalledWith(0.6, mockAudioContext.currentTime, 0.05);
  });

  it('restores static master and aux values after lane fallback', () => {
    const guard = TestBed.inject(AutomationLaneGuardService);
    service.setMasterOutputLevel(0.42);
    service.setMasterMakeupDb(3);
    service.setMasterToneEq({ lowShelfDb: 4, lowMidDb: -2, highShelfDb: 5 });
    service.setMasterFilterHz(8000);
    service.setMasterLimiterThreshold(-1.5);
    service.configureCompressor({ threshold: -18, ratio: 4 });
    service.setMasterReverbWet(0.3);
    service.setMasterEchoWet(0.7);

    const masterParams = [
      'volume',
      'makeup',
      'lowShelf',
      'lowMid',
      'highShelf',
      'filterHz',
      'limiterThreshold',
      'compressorThreshold',
      'compressorRatio',
    ];
    for (const parameter of masterParams) {
      service.captureAutomationFallback('master', parameter);
    }
    service.captureAutomationFallback('aux:reverb', 'volume');
    service.captureAutomationFallback('aux:echo', 'volume');

    const lanes = [
      ...masterParams.map((parameter) => activeLane('master', parameter)),
      activeLane('aux:reverb', 'volume'),
      activeLane('aux:echo', 'volume'),
    ];
    guard.registerSource(() => lanes);
    guard.withoutGuard(() => {
      service.setMasterOutputLevel(0.9);
      service.setMasterMakeupDb(-6);
      service.setMasterToneEq({ lowShelfDb: -8, lowMidDb: 6, highShelfDb: -4 });
      service.setMasterFilterHz(500);
      service.setMasterLimiterThreshold(-4);
      service.configureCompressor({ threshold: -30, ratio: 12 });
      service.setMasterReverbWet(0.9);
      service.setMasterEchoWet(0.1);
    });
    expect(service.masterGainValue()).toBe(0.9);
    expect(service.getMasterMakeupDb()).toBe(-6);

    guard.registerSource(() => []);
    for (const parameter of masterParams) {
      service.restoreAutomationFallback('master', parameter);
    }
    service.restoreAutomationFallback('aux:reverb', 'volume');
    service.restoreAutomationFallback('aux:echo', 'volume');

    expect(service.masterGainValue()).toBe(0.42);
    expect(service.getMasterMakeupDb()).toBe(3);
    expect(service.getMasterToneEq()).toMatchObject({
      lowShelfDb: 4,
      lowMidDb: -2,
      highShelfDb: 5,
    });
    expect(service.getCompressorSettings()).toEqual({
      threshold: -18,
      ratio: 4,
    });
    expect(service.getMasteringTargets().truePeak).toBe(-1.5);
    const filter = (service as any).masterEQ.frequency.setTargetAtTime as jest.Mock;
    const reverb = (service as any).reverbWet.gain.setTargetAtTime as jest.Mock;
    const echo = (service as any).echoWet.gain.setTargetAtTime as jest.Mock;
    expect(filter).toHaveBeenLastCalledWith(
      8000,
      mockAudioContext.currentTime,
      0.05,
    );
    expect(reverb).toHaveBeenLastCalledWith(
      0.3,
      mockAudioContext.currentTime,
      0.05,
    );
    expect(echo).toHaveBeenLastCalledWith(
      0.7,
      mockAudioContext.currentTime,
      0.05,
    );
  });

  it('should bypass saturation when amount is zero', () => {
    service.setSaturation(0.4);
    service.setSaturation(0);
    expect(service.saturationNode.curve).toBeNull();
    expect(service.saturationNode.oversample).toBe('none');
  });

  it('should toggle metronome on and off', () => {
    expect(service.metronomeEnabled()).toBe(false);
    const result1 = service.toggleMetronome();
    expect(result1).toBe(true);
    expect(service.metronomeEnabled()).toBe(true);
    const result2 = service.toggleMetronome();
    expect(result2).toBe(false);
    expect(service.metronomeEnabled()).toBe(false);
  });

  it('auditions one click when enabled while stopped', () => {
    mockAudioContext.createOscillator.mockClear();
    expect(service.toggleMetronome()).toBe(true);
    expect(mockAudioContext.createOscillator).toHaveBeenCalledTimes(1);
  });

  it('routes the master through a mono sum and remembers the choice', () => {
    localStorage.clear();
    expect(service.setMonoMonitoring(true)).toBe(true);
    expect(service.monoMonitoring()).toBe(true);
    expect(service.abMatchGain.disconnect).toHaveBeenCalledWith(
      mockAudioContext.destination,
    );
    expect(service['monoSumMerger'].connect).toHaveBeenCalledWith(
      mockAudioContext.destination,
    );
    expect(
      JSON.parse(localStorage.getItem('smuve_studio_transport_prefs') || '{}')
        .mono,
    ).toBe(true);

    expect(service.toggleMonoMonitoring()).toBe(false);
    expect(service.monoMonitoring()).toBe(false);
    expect(
      JSON.parse(localStorage.getItem('smuve_studio_transport_prefs') || '{}')
        .mono,
    ).toBe(false);
  });

  it('persists the Play/audio and MIDI count-in bars independently', () => {
    localStorage.clear();
    expect(service.setCountInBars(2, 'audio')).toBe(2);
    expect(service.setCountInBars(1, 'midi')).toBe(1);
    expect(service.countInBars()).toBe(2);
    expect(service.midiCountInBars()).toBe(1);
    expect(
      JSON.parse(localStorage.getItem('smuve_studio_transport_prefs') || '{}'),
    ).toMatchObject({ countInBars: 2, midiCountInBars: 1 });

    expect(service.setCountInBars(5, 'audio')).toBe(2);
    expect(service.setCountInBars(-1, 'midi')).toBe(0);
    expect(
      JSON.parse(localStorage.getItem('smuve_studio_transport_prefs') || '{}'),
    ).toMatchObject({ countInBars: 2, midiCountInBars: 0 });
  });

  it('applies and clamps the A/B level-match trim on the master output stage', () => {
    service.setAbMatchGainDb(99);

    expect(service.getAbMatchGainDb()).toBe(12);
    expect(service.abMatchGain.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(
      10 ** (12 / 20),
      0.02,
    );

    service.setAbMatchGainDb(-99);
    expect(service.getAbMatchGainDb()).toBe(-12);
    expect(service.abMatchGain.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(
      10 ** (-12 / 20),
      0.02,
    );

    service.setAbMatchGainDb(Number.NaN);
    expect(service.getAbMatchGainDb()).toBe(0);
  });

  it('applies and clamps a per-strip A/B trim', () => {
    const node = {
      gain: {
        value: 1,
        setValueAtTime: jest.fn(),
        cancelScheduledValues: jest.fn(),
        linearRampToValueAtTime: jest.fn(),
      },
    };
    (service as any).trackAbMatchGains = new Map([['t1', node]]);
    (service as any).trackAbMatchValues = new Map();

    service.setTrackAbMatchGainDb('t1', 99);
    expect(service.getTrackAbMatchGainDb('t1')).toBe(12);
    expect(node.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(
      10 ** (12 / 20),
      0.02,
    );

    service.setTrackAbMatchGainDb('t1', -99);
    expect(service.getTrackAbMatchGainDb('t1')).toBe(-12);
    expect(node.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(
      10 ** (-12 / 20),
      0.02,
    );
  });

  it('taps all eight aux sends from the per-strip A/B trim', () => {
    service.getTrackOutput('t1');
    const trim = (service as any).trackAbMatchGains.get('t1');
    const sendA = (service as any).trackSendAGains.get('t1');
    const sendB = (service as any).trackSendBGains.get('t1');
    const sendC = (service as any).trackSendCGains.get('t1');
    const sendD = (service as any).trackSendDGains.get('t1');
    const sendE = (service as any).trackSendEGains.get('t1');
    const sendF = (service as any).trackSendFGains.get('t1');
    const sendG = (service as any).trackSendGGains.get('t1');
    const sendH = (service as any).trackSendHGains.get('t1');

    expect(trim.connect).toHaveBeenCalledWith(sendA);
    expect(trim.connect).toHaveBeenCalledWith(sendB);
    expect(trim.connect).toHaveBeenCalledWith(sendC);
    expect(trim.connect).toHaveBeenCalledWith(sendD);
    expect(trim.connect).toHaveBeenCalledWith(sendE);
    expect(trim.connect).toHaveBeenCalledWith(sendF);
    expect(trim.connect).toHaveBeenCalledWith(sendG);
    expect(trim.connect).toHaveBeenCalledWith(sendH);
    expect(sendA.gain.value).toBe(0);
    expect(sendB.gain.value).toBe(0);
    expect(sendC.gain.value).toBe(0);
    expect(sendD.gain.value).toBe(0);
    expect(sendE.gain.value).toBe(0);
    expect(sendF.gain.value).toBe(0);
    expect(sendG.gain.value).toBe(0);
    expect(sendH.gain.value).toBe(0);
    expect(sendC.connect).toHaveBeenCalledWith(service.sendCReturn);
    expect(sendD.connect).toHaveBeenCalledWith(service.sendDReturn);
    expect(sendE.connect).toHaveBeenCalledWith(service.sendEReturn);
    expect(sendF.connect).toHaveBeenCalledWith(service.sendFReturn);
    expect(sendG.connect).toHaveBeenCalledWith(service.sendGReturn);
    expect(sendH.connect).toHaveBeenCalledWith(service.sendHReturn);

    const sendMeters = (service as any).trackSendAnalysers.get('t1');
    expect(sendA.connect).toHaveBeenCalledWith(sendMeters.a);
    expect(sendB.connect).toHaveBeenCalledWith(sendMeters.b);
    expect(sendC.connect).toHaveBeenCalledWith(sendMeters.c);
    expect(sendD.connect).toHaveBeenCalledWith(sendMeters.d);
    expect(sendE.connect).toHaveBeenCalledWith(sendMeters.e);
    expect(sendF.connect).toHaveBeenCalledWith(sendMeters.f);
    expect(sendG.connect).toHaveBeenCalledWith(sendMeters.g);
    expect(sendH.connect).toHaveBeenCalledWith(sendMeters.h);
  });

  it('builds and tears down an isolated per-strip wet return', () => {
    service.beginTrackAbMeasurement('t1');
    const chain = (service as any).trackIsolatedReturns.get('t1');

    expect(chain).toBeTruthy();
    expect(chain.reverb.buffer).toBe((service as any).reverbConvolver.buffer);
    expect((service as any).trackSendAGains.get('t1').connect).toHaveBeenCalledWith(
      chain.reverb,
    );
    expect((service as any).trackSendBGains.get('t1').connect).toHaveBeenCalledWith(
      chain.echoDelay,
    );
    expect(chain.reverbWet.connect).toHaveBeenCalledWith(chain.reverbMeter);
    expect(chain.echoWet.connect).toHaveBeenCalledWith(chain.echoMeter);
    expect(chain.sink.gain.value).toBe(0);
    expect(chain.sink.connect).toHaveBeenCalledWith(service.ctx.destination);

    service.endTrackAbMeasurement('t1');
    expect((service as any).trackIsolatedReturns.has('t1')).toBe(false);
  });

  it('uses isolated return meters instead of send-feed estimates when present', () => {
    const wave = (value: number) => ({
      fftSize: 4,
      getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(value),
    });
    (service as any).trackAnalysers = new Map([['t1', wave(0.5)]]);
    (service as any).trackSendAnalysers = new Map([
      ['t1', { a: wave(0.1), b: wave(0.1) }],
    ]);
    (service as any).trackIsolatedReturns = new Map([
      ['t1', { reverbMeter: wave(0.5), echoMeter: wave(0.5) }],
    ]);

    // Direct 0.5 plus isolated wet 0.5 + 0.5, not the raw send feed.
    expect(service.getTrackMomentaryLevelDb('t1')).toBeCloseTo(-1.25, 1);
  });

  it('reports a strip RMS level and silence without a meter', () => {
    const analyser = {
      fftSize: 4,
      getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(0.5),
    };
    (service as any).trackAnalysers = new Map([['t1', analyser]]);
    expect(service.getTrackMomentaryLevelDb('t1')).toBeCloseTo(-6.02, 1);
    expect(service.getTrackMomentaryLevelDb('missing')).toBe(-120);
  });

  it('folds send-feed level into the strip measurement using return wet gains', () => {
    const wave = (value: number) => ({
      fftSize: 4,
      getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(value),
    });
    (service as any).trackAnalysers = new Map([['t1', wave(0.5)]]);
    (service as any).trackSendAnalysers = new Map([
      ['t1', { a: wave(0.5), b: wave(0.5) }],
    ]);
    (service as any).reverbWet = { gain: { value: 1 } };
    (service as any).echoWet = { gain: { value: 1 } };

    // 0.5² direct + 0.5² send A + 0.5² send B = 0.75 → −1.25 dBFS.
    expect(service.getTrackMomentaryLevelDb('t1')).toBeCloseTo(-1.25, 1);
  });

  it('should set metronome volume within bounds', () => {
    service.setMetronomeVolume(0.75);
    expect(service.metronomeVolume()).toBe(0.75);

    // Test clamping
    service.setMetronomeVolume(1.5);
    expect(service.metronomeVolume()).toBe(1);

    service.setMetronomeVolume(-0.5);
    expect(service.metronomeVolume()).toBe(0);
  });

  it('should not play metronome click when disabled', () => {
    service.metronomeEnabled.set(false);
    service.playMetronomeClick(0, true);
    // Should not create oscillator when metronome is disabled
    expect(mockAudioContext.createOscillator).not.toHaveBeenCalled();
  });

  it('should play metronome click when enabled', () => {
    service.metronomeEnabled.set(true);
    service.playMetronomeClick(0, true);
    expect(mockAudioContext.resume).toHaveBeenCalled();
    expect(mockAudioContext.createOscillator).toHaveBeenCalled();
    expect(mockAudioContext.createGain).toHaveBeenCalled();
  });

  it('adds subdivision clicks inside the beat without moving the beat itself', () => {
    service.metronomeEnabled.set(true);
    service.metronomeVolume.set(0.5);
    service.clickSubdivision.set('eighths');
    service.isPlaying.set(true);
    mockAudioContext.currentTime = 0;
    mockAudioContext.createOscillator.mockClear();

    // 240 BPM: a sixteenth is 0.0625 s, so a beat is 0.25 s.
    (service as any).handleTick(0, 0.01, 0.0625);

    const oscillators = mockAudioContext.createOscillator.mock.results.map(
      (result: any) => result.value,
    );
    expect(oscillators).toHaveLength(2);
    // The beat keeps its bar accent at the beat's own time...
    expect(oscillators[0].frequency.setValueAtTime).toHaveBeenCalledWith(
      1000,
      0.01,
    );
    // ...and the off-beat lands halfway through it, lower and quieter.
    expect(oscillators[1].frequency.setValueAtTime).toHaveBeenCalledWith(
      480,
      0.135,
    );
  });

  it('places triplet clicks on exact thirds of the beat', () => {
    service.metronomeEnabled.set(true);
    service.clickSubdivision.set('triplets');
    service.isPlaying.set(true);
    mockAudioContext.currentTime = 0;
    mockAudioContext.createOscillator.mockClear();

    (service as any).handleTick(0, 0.01, 0.0625);

    const oscillators = mockAudioContext.createOscillator.mock.results.map(
      (result: any) => result.value,
    );
    expect(oscillators).toHaveLength(3);
    expect(oscillators[1].frequency.setValueAtTime).toHaveBeenCalledWith(
      480,
      0.01 + 0.25 / 3,
    );
    expect(oscillators[2].frequency.setValueAtTime).toHaveBeenCalledWith(
      480,
      0.01 + (0.25 * 2) / 3,
    );
  });

  it('uses the count-in level instead of the click volume', () => {
    service.metronomeEnabled.set(false);
    service.countInLevel.set(0.9);
    mockAudioContext.createGain.mockClear();

    service.playMetronomeClick(0.5, true, true, service.countInLevel());

    const gains = mockAudioContext.createGain.mock.results.map(
      (result: any) => result.value,
    );
    const envelope = gains.find((gain: any) =>
      gain.gain.setTargetAtTime.mock.calls.some((call: any[]) => call[0] === 0.9),
    );
    expect(envelope).toBeTruthy();
    expect(envelope.gain.setTargetAtTime).toHaveBeenCalledWith(0.9, 0.502, 0.001);
  });

  it('changes the click voice with the timbre setting', () => {
    service.metronomeEnabled.set(true);
    service.setClickSound('wood');
    mockAudioContext.createOscillator.mockClear();

    service.playMetronomeClick(0.1, true);

    const osc =
      mockAudioContext.createOscillator.mock.results.at(-1)!.value;
    expect(osc.type).toBe('square');
    expect(osc.frequency.setValueAtTime).toHaveBeenCalledWith(1500, 0.1);
  });

  it('runs the click clock in click-only mode without scheduling the song', () => {
    service.metronomeEnabled.set(false);
    service.startClickOnly();

    expect(service.metronomeEnabled()).toBe(true);
    expect(service.playMode()).toBe('pattern');

    // The mock context stays suspended, so start() arms asynchronously and
    // cannot set the transport flag before this test drives one tick. Arm it
    // the way a running context would.
    service.isPlaying.set(true);

    const scheduled = jest.fn();
    service.onScheduleStep = scheduled;
    service.clickSubdivision.set('none');
    mockAudioContext.currentTime = 0;
    mockAudioContext.createOscillator.mockClear();

    (service as any).handleTick(0, 0.01, 0.0625);

    expect(scheduled).not.toHaveBeenCalled();
    expect(mockAudioContext.createOscillator).toHaveBeenCalledTimes(1);

    service.stopClickOnly();
    expect(service.isPlaying()).toBe(false);
  });

  it('moves the click bus off the master chain when its output is direct', () => {
    service.metronomeEnabled.set(true);
    service.playMetronomeClick(0.1, true);
    const bus = (service as any).clickBus;
    expect(bus.connect).toHaveBeenCalledWith(service.masterGain);

    expect(service.setClickOutput('direct')).toBe('direct');
    expect(bus.disconnect).toHaveBeenCalled();
    expect(bus.connect).toHaveBeenLastCalledWith(mockAudioContext.destination);

    expect(service.setClickOutput('mix')).toBe('mix');
    expect(bus.connect).toHaveBeenLastCalledWith(service.masterGain);
  });

  it('should shape synth notes and capture midi when recording', () => {
    service.isRecording.set(true);
    service.antialiasEnabled.set(false);
    service.recorder.pendingMidi = [];

    service.playSynth(1.25, 440, 0.5, 2, -0.25, {
      type: 'square',
      attack: 0.02,
      release: 0.3,
    });

    const oscillators = mockAudioContext.createOscillator.mock.results.map(
      (r: any) => r.value
    );
    const osc =
      oscillators.find((o: any) => o.type === 'square') || oscillators.at(-1);
    const gains = mockAudioContext.createGain.mock.results.map(
      (r: any) => r.value
    );
    const vca = gains.find((g: any) => g.gain.setValueAtTime.mock.calls.some((call: any[]) => call[0] === 0 && call[1] === 1.25));
    const panners = mockAudioContext.createStereoPanner.mock.results.map(
      (r: any) => r.value
    );
    const panner =
      panners.find((p: any) => p.pan.setValueAtTime.mock.calls.length > 0) ||
      panners.at(-1);

    expect(osc.type).toBe('square');
    expect(osc.frequency.setValueAtTime).toHaveBeenCalledWith(440, 1.25);
    expect(panner.pan.setValueAtTime).toHaveBeenCalledWith(-0.25, 1.25);
    // The envelope opens from silence and ramps to its peak after the attack.
    expect(vca.gain.setValueAtTime).toHaveBeenCalledWith(0, 1.25);
    expect(vca.gain.linearRampToValueAtTime).toHaveBeenCalledWith(2, 1.27);
    expect(vca.gain.exponentialRampToValueAtTime).toHaveBeenCalledWith(
      0.001,
      1.25 + 0.5 + 0.3
    );
    expect(osc.start).toHaveBeenCalledWith(1.25);
    expect(osc.stop).toHaveBeenCalledWith(1.25 + 0.5 + 0.3 + 0.1);
    expect(service.recorder.pendingMidi).toEqual([
      {
        pitch: 69,
        startTime: 1.25,
        duration: 0.5,
        velocity: 2,
      },
    ]);
  });

  it('should clamp buffer playback gain and velocity envelopes', () => {
    const buffer = {} as AudioBuffer;

    service.triggerSampler(1, buffer, 2, 0.8, 0.4, 1);

    const source =
      mockAudioContext.createBufferSource.mock.results.at(-1)?.value;
    const gains = mockAudioContext.createGain.mock.results.map(
      (r: any) => r.value
    );
    const vca =
      gains.find((g: any) => g.gain.setTargetAtTime.mock.calls.length > 0) ||
      gains.at(-1);
    const panners = mockAudioContext.createStereoPanner.mock.results.map(
      (r: any) => r.value
    );
    const panner =
      panners.find((p: any) => p.pan.setValueAtTime.mock.calls.length > 0) ||
      panners.at(-1);

    expect(source.buffer).toBe(buffer);
    expect(panner.pan.setValueAtTime).toHaveBeenCalledWith(0.4, 2);
    expect(vca.gain.setTargetAtTime).toHaveBeenCalledWith(0.8, 2, 0.005);
    expect(source.start).toHaveBeenCalledWith(2);
  });

  it('caps sampler voices per pad key and steals the oldest hit', () => {
    const buffer = { duration: 10 } as AudioBuffer;
    service.triggerSampler(
      1, buffer, 0, 0.8, 0, 10, 1, 0, 0, 0, 0, 48000, 2, false, 0, [],
      'linear', null, 'pad:36', 1,
    );
    const first = mockAudioContext.createBufferSource.mock.results.at(-1)?.value;
    service.triggerSampler(
      1, buffer, 0, 0.8, 0, 10, 1, 0, 0, 0, 0, 48000, 2, false, 0, [],
      'linear', null, 'pad:36', 1,
    );
    expect(first.stop).toHaveBeenLastCalledWith(0.01);
  });

  it('caps synth voices per pad key below the device budget', () => {
    service.playSynth(0, 440, 4, 0.8, 0, {
      type: 'sine',
      voiceKey: 'pad:36',
      maxVoices: 1,
    });
    service.playSynth(0, 440, 4, 0.8, 0, {
      type: 'sine',
      voiceKey: 'pad:36',
      maxVoices: 1,
    });
    expect(service.activeVoiceCount()).toBe(1);
  });

  it('seeks buffered clips into the source and fade, then stops them with transport', () => {
    const buffer = { duration: 10 } as AudioBuffer;
    service.triggerSampler(1, buffer, 2, 0.8, 0, 4, 1, 4, 0, 3, 4, 48000, 2, true, 2);
    const source = mockAudioContext.createBufferSource.mock.results.at(-1)?.value;
    const vca = mockAudioContext.createGain.mock.results.map((result: any) => result.value)
      .find((gain: any) => gain.gain.setValueAtTime.mock.calls.some((call: any[]) => call[0] === 0.4 && call[1] === 2));
    expect(source.start).toHaveBeenCalledWith(2, 3);
    expect(vca.gain.setValueAtTime).toHaveBeenCalledWith(0.4, 2);
    expect(vca.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.8, 4);
    service.allNotesOff();
    expect(source.stop).toHaveBeenLastCalledWith(0);
  });

  it('should schedule a SampleStreamer resident window at the requested source offset', () => {
    const windowBuffer = { duration: 12, sampleRate: 48000 } as AudioBuffer;
    const streamer = {
      setPlayhead: jest.fn(),
      getResidentBuffer: jest.fn(() => windowBuffer),
      getResidentStartSeconds: jest.fn(() => 0),
      getSampleRate: jest.fn(() => 48000),
      getRemainingSecondsFrom: jest.fn(() => 6),
      advancePlayhead: jest.fn(),
    } as any;

    service.triggerSampler(
      1,
      streamer,
      1.5,
      0.9,
      -0.2,
      4,
      1,
      0,
      0,
      2,
      4,
      48000,
      2
    );

    const source =
      mockAudioContext.createBufferSource.mock.results.at(-1)?.value;
    expect(streamer.setPlayhead).toHaveBeenCalledWith(2 * 48000);
    expect(source.buffer).toBe(windowBuffer);
    expect(source.start).toHaveBeenCalledWith(1.5, 2, 4);
    expect(streamer.advancePlayhead).not.toHaveBeenCalled();
  });

  it('schedules a streamed clip as contiguous resident windows up to source end', () => {
    const first = { duration: 4, sampleRate: 48000 } as AudioBuffer;
    const second = { duration: 4, sampleRate: 48000 } as AudioBuffer;
    const streamer = {
      setPlayhead: jest.fn(),
      getResidentBuffer: jest.fn().mockReturnValueOnce(first).mockReturnValueOnce(second),
      getResidentStartSeconds: jest.fn().mockReturnValueOnce(0).mockReturnValue(4),
      getDuration: jest.fn(() => 8),
      getSampleRate: jest.fn(() => 48000),
      getRemainingSecondsFrom: jest.fn(() => 8),
      advancePlayhead: jest.fn(),
    } as any;
    service.triggerSampler(1, streamer, 0, 1, 0, 8, 1, 0, 0, 0, 8, 48000, 2);
    const sources = mockAudioContext.createBufferSource.mock.results.map((result: any) => result.value);
    expect(sources.at(-2).start).toHaveBeenCalledWith(0, 0, 4);
    expect(sources.at(-1).start).toHaveBeenCalledWith(4, 0, 4);
    expect(streamer.setPlayhead).toHaveBeenLastCalledWith(4 * 48000);
  });

  it('schedules compressed streamer windows asynchronously as each window ends', async () => {
    jest.useFakeTimers();
    try {
      const first = { duration: 4, sampleRate: 48000 } as AudioBuffer;
      const second = { duration: 4, sampleRate: 48000 } as AudioBuffer;
      const streamer = {
        setPlayhead: jest.fn(),
        getResidentBuffer: jest.fn(() => first),
        isAsyncWindowed: jest.fn(() => true),
        prepareWindowAt: jest.fn().mockResolvedValue(second),
        getResidentStartSeconds: jest
          .fn()
          .mockReturnValueOnce(0)
          .mockReturnValue(4),
        getDuration: jest.fn(() => 8),
        getSampleRate: jest.fn(() => 48000),
        getRemainingSecondsFrom: jest.fn(() => 8),
        advancePlayhead: jest.fn(),
      } as any;

      service.triggerSampler(1, streamer, 0, 1, 0, 8, 1, 0, 0, 0, 8, 48000, 2, true);
      const firstSource =
        mockAudioContext.createBufferSource.mock.results.at(-1)?.value;
      expect(firstSource.start).toHaveBeenCalledWith(0, 0, 4);

      jest.advanceTimersByTime(2000);
      await Promise.resolve();
      await Promise.resolve();
      const secondSource =
        mockAudioContext.createBufferSource.mock.results.at(-1)?.value;
      expect(streamer.prepareWindowAt).toHaveBeenCalledWith(4 * 48000);
      expect(secondSource.start).toHaveBeenCalledWith(4, 0, 4);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should schedule metronome and step callbacks with lookahead timing', () => {
    // scheduler() refuses to hand out ticks while the context is suspended.
    mockAudioContext.state = 'running';
    service.metronomeEnabled.set(true);
    const scheduled = jest.fn();
    service.onScheduleStep = scheduled;
    service.tempo.set(120);
    (service as any).nextNoteTime = 0.01;
    service.tempo.set(240);
    mockAudioContext.currentTime = 0;
    // handleTick only schedules while transport is playing; do not call
    // start() here because it would overwrite nextNoteTime with
    // currentTime + 0.05 and break the exact lookahead assertions below.
    service.isPlaying.set(true);

    (service as any).scheduler();

    expect(scheduled).toHaveBeenNthCalledWith(
      1,
      0,
      0.01,
      0.0625,
      0,
      false,
      expect.objectContaining({ step: 0, ticksPerStep: 240 }),
    );
    expect(scheduled).toHaveBeenNthCalledWith(
      2,
      1,
      0.0725,
      0.0625,
      1,
      false,
      expect.objectContaining({ step: 1, ticksPerStep: 240 }),
    );
    // expect(service.currentBeat()).toBe(1 / 4); // setTimeout async

    const oscillators = mockAudioContext.createOscillator.mock.results.map(
      (r: any) => r.value
    );
    const osc =
      oscillators.find((o: any) => o.type === 'square') || oscillators.at(-1);
    expect(osc.frequency.setValueAtTime).toHaveBeenCalled();
  });

  it('should use the fixed scheduler interval', async () => {
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    mockAudioContext.state = 'running';

    // start() begins the clock synchronously only for a running context; for a
    // suspended one it resolves first, so the expectation must wait for it.
    await service.start();

    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 25);
    setIntervalSpy.mockRestore();
    service.stop();
  });

  it('should update adaptive performance tier from cpu load', () => {
    service.updateAdaptivePerformance(80);
    expect(service.performanceTier()).toBe('performance');

    service.updateAdaptivePerformance(30);
    expect(service.performanceTier()).toBe('ultra');
  });

  it('should support sidechain routing matrix', () => {
    service.connectSidechain('kick', 'bass');
    service.connectSidechain('kick', 'pad');
    expect(service.sidechainEnabled()).toBe(true);
    expect(service.getSidechainRouting()).toEqual([
      { triggerTrackId: 'kick', targetTrackIds: ['bass', 'pad'] },
    ]);

    service.disconnectSidechain('kick', 'pad');
    expect(service.getSidechainRouting()).toEqual([
      { triggerTrackId: 'kick', targetTrackIds: ['bass'] },
    ]);
  });

  it('should apply production parameters to tracked channels and globals', () => {
    service.ensureTrack({ id: 101, gain: 0.8, pan: 0 });
    service.applyProductionParameter('101', 'gain', 1.1);
    service.applyProductionParameter('101', 'pan', 0.2);
    service.applyProductionParameter('101', 'sendA', 0.4);
    service.applyProductionParameter('0', 'tempo', 130);

    expect(service.tempo()).toBe(130);
  });

  it('moves the fader for a `volume` lane, the name the curve editor offers', () => {
    // `updateTrack` only reacts to `gain`; a lane stored as `volume` used to
    // draw a curve that reached no node at all.
    service.ensureTrack({ id: 102, gain: 0.8, pan: 0 });
    service.applyProductionParameter('102', 'volume', 0.25);

    const fader = (service as any).trackFaderGains.get('102');
    expect(fader.gain.setTargetAtTime).toHaveBeenCalledWith(
      0.25,
      expect.any(Number),
      expect.any(Number),
    );
  });

  it('applies stereo width with a mid/side stage and keeps pan independent', () => {
    service.updateTrack('104', { pan: -0.25, stereoWidth: 0.5, gain: 0.8 });
    const stage = (service as any).trackStereoWidthStages.get('104');
    const panner = (service as any).trackWidthNodes.get('104');

    expect(stage).toBeTruthy();
    // Width +0.5 widens the side gain to 1.5 on both sides.
    expect(stage.sideL.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      1.5,
      0,
      0.05,
    );
    expect(stage.sideR.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      -1.5,
      0,
      0.05,
    );
    expect(panner.pan.setTargetAtTime).toHaveBeenLastCalledWith(-0.25, 0, 0.05);

    // A pan move reaches only the panner, not the width stage.
    stage.sideL.gain.setTargetAtTime.mockClear();
    stage.sideR.gain.setTargetAtTime.mockClear();
    service.updateTrack('104', { pan: 0.4 });
    expect(stage.sideL.gain.setTargetAtTime).not.toHaveBeenCalled();
    expect(stage.sideR.gain.setTargetAtTime).not.toHaveBeenCalled();
    expect(panner.pan.setTargetAtTime).toHaveBeenLastCalledWith(0.4, 0, 0.05);

    // Width -1 collapses the side bus to mono.
    service.updateTrack('104', { stereoWidth: -1 });
    expect(stage.sideL.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0,
      0,
      0.05,
    );
    expect(
      stage.sideR.gain.setTargetAtTime.mock.calls.at(-1)![0],
    ).toBeCloseTo(0, 6);

    // Width 0 is neutral and is not rescheduled while it stays the same.
    service.updateTrack('104', { stereoWidth: 0 });
    expect(stage.sideL.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      1,
      0,
      0.05,
    );
    expect(stage.sideR.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      -1,
      0,
      0.05,
    );
    stage.sideL.gain.setTargetAtTime.mockClear();
    service.updateTrack('104', { stereoWidth: 0 });
    expect(stage.sideL.gain.setTargetAtTime).not.toHaveBeenCalled();
  });

  it('puts the width stage before the channel pan so narrowing keeps a panned track in place', () => {
    service.updateTrack('106', { pan: -0.8, stereoWidth: -1, gain: 0.8 });
    const stage = (service as any).trackStereoWidthStages.get('106');
    const panner = (service as any).trackWidthNodes.get('106');
    const filter = (service as any).trackFilterNodes.get('106');
    const panComp = (service as any).trackPanLawGains.get('106');

    expect(stage).toBeTruthy();
    expect(filter.connect).toHaveBeenCalledWith(stage.input);
    expect(stage.output.connect).toHaveBeenCalledWith(panner);
    expect(panner.connect).toHaveBeenCalledWith(panComp);
    expect(panner.connect).not.toHaveBeenCalledWith(stage.input);
  });

  it('snaps width on an immediate automation start instead of gliding from static width', () => {
    service.updateTrack('105', { stereoWidth: 1 });
    const stage = (service as any).trackStereoWidthStages.get('105');
    stage.sideL.gain.setTargetAtTime.mockClear();
    stage.sideL.gain.setValueAtTime.mockClear();
    stage.sideR.gain.setValueAtTime.mockClear();

    service.applyProductionParameter('105', 'stereoWidth', -1, 0.125, true);

    expect(stage.sideL.gain.cancelScheduledValues).toHaveBeenCalledWith(0);
    expect(stage.sideL.gain.setValueAtTime).toHaveBeenCalledWith(0, 0);
    expect(stage.sideR.gain.setValueAtTime.mock.calls.at(-1)![0]).toBeCloseTo(0, 6);
    expect(stage.sideL.gain.setTargetAtTime).not.toHaveBeenCalled();
  });

  it('keeps the VCA multiplier when the channel fader or mute changes', () => {
    service.ensureTrack({ id: 103, gain: 0.8, pan: 0 });
    const fader = (service as any).trackFaderGains.get('103');
    service.setVcaMultiplier('103', 0.5);

    service.updateTrack('103', { gain: 0.6 });
    expect(fader.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0.3,
      expect.any(Number),
      expect.any(Number),
    );

    service.updateTrack('103', { muted: true });
    expect(fader.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0,
      expect.any(Number),
      expect.any(Number),
    );

    service.updateTrack('103', { muted: false });
    expect(fader.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0.3,
      expect.any(Number),
      expect.any(Number),
    );

    // A muted channel must stay muted while the VCA or base fader moves.
    service.updateTrack('103', { muted: true });
    service.setVcaMultiplier('103', 0.25);
    expect(fader.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(
      0,
      expect.any(Number),
    );
    service.setBaseFaderGain('103', 0.9);
    expect(fader.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(
      0,
      expect.any(Number),
    );
  });

  it('exposes the aux return settings the offline bounce rebuilds', () => {
    const snapshot = service.getSendBusSnapshot();
    expect(snapshot.impulse).toBe((service as any).reverbConvolver.buffer);
    expect(snapshot.reverbWet).toBeCloseTo(service.reverbWet.gain.value, 5);
    expect(snapshot.echo.wet).toBeCloseTo(service.echoWet.gain.value, 5);
    expect(snapshot.echo.feedback).toBeCloseTo(
      (service as any).echoFeedback.gain.value,
      5,
    );
    expect(snapshot.echo.dampingHz).toBe(
      (service as any).echoDamp.frequency.value,
    );
    expect(snapshot.chorus.wet).toBeCloseTo(service.auxChorusWet.gain.value, 5);
    expect(snapshot.room.wet).toBeCloseTo(service.auxDRoomWet.gain.value, 5);
    expect(snapshot.room.impulse).toBe(
      (service as any).auxDRoomConvolver.buffer,
    );
    expect(snapshot.plate.wet).toBeCloseTo(service.auxEPlateWet.gain.value, 5);
    expect(snapshot.plate.impulse).toBe(
      (service as any).auxEPlateConvolver.buffer,
    );
    expect(snapshot.pingPong.wet).toBeCloseTo(
      service.auxFPingPongWet.gain.value,
      5,
    );
    expect(snapshot.pingPong.feedback).toBeCloseTo(
      (service as any).auxFPingPongFeedbackL.gain.value,
      5,
    );
    expect(snapshot.flanger.wet).toBeCloseTo(
      service.auxGFlangerWet.gain.value,
      5,
    );
    expect(snapshot.flanger.feedback).toBeCloseTo(
      (service as any).auxGFlangerFeedback.gain.value,
      5,
    );
    expect(snapshot.spring.wet).toBeCloseTo(service.auxHSpringWet.gain.value, 5);
    expect(snapshot.spring.impulse).toBe(
      (service as any).auxHSpringConvolver.buffer,
    );
    expect(snapshot.effects).toEqual(DEFAULT_AUX_BUS_EFFECTS);
  });

  it('routes any aux bus to the selected effect and saves the choice', () => {
    const oldGate = (service as any).auxBusGates.A.reverb;
    const newGate = (service as any).auxBusGates.A.spring;
    expect(oldGate.gain.value).toBe(1);
    expect(newGate.gain.value).toBe(0);

    expect(service.setAuxBusEffect('A', 'spring')).toBe(true);
    expect(service.auxBusEffects().A).toBe('spring');
    expect(service.getSendBusSnapshot().effects.A).toBe('spring');
    expect(oldGate.gain.setTargetAtTime).toHaveBeenCalledWith(
      0,
      mockAudioContext.currentTime,
      0.015,
    );
    expect(newGate.gain.setTargetAtTime).toHaveBeenCalledWith(
      1,
      mockAudioContext.currentTime,
      0.015,
    );
    expect(localStorage.getItem(AUX_BUS_EFFECTS_STORAGE_KEY)).toContain(
      'spring',
    );

    expect(service.setAuxBusEffect('Z', 'reverb')).toBe(false);
    expect(service.setAuxBusEffect('A', 'delay')).toBe(false);
    expect(service.setAuxBusEffect('A', 'spring')).toBe(true);

    service.setAuxBusEffect('A', 'reverb');
    localStorage.removeItem(AUX_BUS_EFFECTS_STORAGE_KEY);
  });

  it('routes a user-defined number of aux buses up to 16', () => {
    const busIGate = (service as any).auxBusGates.I.reverb;
    expect(service.auxBusIds()).toHaveLength(8);
    expect(service.auxBusIds()).not.toContain('I');
    expect(busIGate.gain.value).toBe(0);

    expect(service.setAuxBusCount(12)).toBe(12);
    expect(service.auxBusIds()).toHaveLength(12);
    expect(service.auxBusIds()).toContain('L');
    expect(service.getSendBusSnapshot().busCount).toBe(12);
    expect(busIGate.gain.setTargetAtTime).toHaveBeenCalledWith(
      1,
      mockAudioContext.currentTime,
      0.015,
    );
    expect(localStorage.getItem(AUX_BUS_COUNT_STORAGE_KEY)).toBe('12');

    service.ensureTrack({ id: 101, gain: 0.8, pan: 0 });
    service.setSendLevel('101', 'I', 0.4);
    const extraSend = (service as any).trackExtraSendGains.get('101').get('I');
    expect(extraSend.gain.setTargetAtTime).toHaveBeenCalledWith(
      0.4,
      mockAudioContext.currentTime,
      0.05,
    );

    expect(service.setAuxBusCount(99)).toBe(16);
    expect(service.setAuxBusCount(0)).toBe(1);
    service.setAuxBusCount(8);
    localStorage.removeItem(AUX_BUS_COUNT_STORAGE_KEY);
  });

  it('drives the reverb send and channel cutoff from their automation lanes', () => {
    service.ensureTrack({ id: 101, gain: 0.8, pan: 0 });
    service.applyProductionParameter('101', 'reverb', 0.35);
    service.applyProductionParameter('101', 'cutoff', 900);

    const sendA = (service as any).trackSendAGains.get('101');
    expect(sendA.gain.setTargetAtTime).toHaveBeenCalledWith(
      0.35,
      expect.any(Number),
      expect.any(Number),
    );

    const filter = (service as any).trackFilterNodes.get('101');
    expect(filter.type).toBe('lowpass');
    expect(filter.frequency.setTargetAtTime).toHaveBeenCalledWith(
      900,
      expect.any(Number),
      expect.any(Number),
    );

    // Out-of-range cutoffs clamp instead of closing/overshooting the channel.
    service.applyProductionParameter('101', 'cutoff', 50000);
    expect(filter.frequency.setTargetAtTime).toHaveBeenLastCalledWith(
      20000,
      expect.any(Number),
      expect.any(Number),
    );
  });

  it('releases sounding voices with a short fade when the transport stops', () => {
    service.playSynth(0, 440, 4, 0.8, 0, { type: 'sine', attack: 0.01 });
    expect(service.activeVoiceCount()).toBe(1);

    service.stop();

    expect(service.activeVoiceCount()).toBe(0);
    const gains = mockAudioContext.createGain.mock.results.map(
      (result: any) => result.value
    );
    expect(
      gains.some(
        (node: any) =>
          node.gain.setTargetAtTime.mock.calls.some(
            (call: any[]) =>
              call[0] === 0.0001 && call[2] === 0.005
          )
      )
    ).toBe(true);
  });

  it('should expose mastering targets and apply safe ceiling', () => {
    service.setMasteringTargets({ lufs: -13, truePeak: -0.2 });
    const targets = service.getMasteringTargets();
    expect(targets.lufs).toBe(-13);
    expect(targets.truePeak).toBe(-0.2);
    // The compressor/limiter share one mock node here, so the meaningful check
    // is that the ceiling was written and the LUFS target never was.
    expect(compressorNode.threshold.setTargetAtTime).toHaveBeenCalledWith(
      -0.2,
      mockAudioContext.currentTime,
      0.05
    );
    expect(compressorNode.threshold.setTargetAtTime).not.toHaveBeenCalledWith(
      -13,
      expect.anything(),
      expect.anything()
    );
  });

  // ── DJ booth deck path ──────────────────────────────────────────────

  const makeDeckBuffer = (duration = 120): AudioBuffer =>
    ({
      duration,
      length: 100,
      numberOfChannels: 2,
      sampleRate: 44100,
      getChannelData: jest.fn().mockReturnValue(new Float32Array(100)),
    } as unknown as AudioBuffer);

  it('routes deck sources through the stem gains into the EQ chain', () => {
    const deck = service.getDeck('A');

    // The per-stem gains were left dangling, so every deck (and every
    // scratch) was silent no matter what the transport did.
    expect(deck.gains.other.connect).toHaveBeenCalledWith(deck.eqLow);
    expect(deck.gains.drums.connect).toHaveBeenCalledWith(deck.eqLow);
    expect(deck.gains.vocals.connect).toHaveBeenCalledWith(deck.eqLow);
  });

  it('plays the groove through a platter monitor while the vinyl is held', () => {
    const deck = service.getDeck('A');
    service.loadDeck('A', makeDeckBuffer());
    deck.pauseOffset = 12;

    service.beginScratchMonitor('A');

    const src = mockAudioContext.createBufferSource.mock.results.at(-1)?.value;
    expect(deck.scratchMonitor).toBe(true);
    // The transport stays stopped — only the monitor is running.
    expect(deck.isPlaying).toBe(false);
    expect(src.start).toHaveBeenCalledWith(0, 12);
    expect(src.connect).toHaveBeenCalledWith(deck.gains.other);

    service.endScratchMonitor('A');

    expect(deck.scratchMonitor).toBe(false);
    expect(src.stop).toHaveBeenCalled();
  });

  it('takes a running transport out of the way when a hand grabs the vinyl', () => {
    const deck = service.getDeck('A');
    service.loadDeck('A', makeDeckBuffer());
    // A transport that has been running for 3 s from 10 s in.
    deck.pauseOffset = 10;
    deck.isPlaying = true;
    deck.startTime = mockAudioContext.currentTime - 3;
    const handPos = service.getDeckProgress('A').position;
    expect(handPos).toBeCloseTo(13, 3);
    const tokenBefore = deck.playToken;

    service.beginScratchMonitor('A');

    // The monitor owns the groove now: the transport is frozen at the point
    // the hand caught it, not left counting up on the wall clock.
    expect(deck.isPlaying).toBe(false);
    expect(deck.pauseOffset).toBeCloseTo(13, 3);
    expect(deck.playToken).toBe(tokenBefore + 1);
    expect(service.getDeckProgress('A').position).toBeCloseTo(13, 3);

    const src = mockAudioContext.createBufferSource.mock.results.at(-1)?.value;
    expect(src.start).toHaveBeenCalledWith(0, 13);
  });

  it('gives an empty platter a velocity-gated scratch texture', () => {
    const deck = service.getDeck('A');

    service.beginScratchMonitor('A');

    const voice = (service as any).scratchTextures.A;
    expect(deck.scratchMonitor).toBe(true);
    expect(voice).toBeDefined();
    expect(voice.source.loop).toBe(true);

    service.scratch('A', 0.5);
    expect(voice.gain.gain.setTargetAtTime).toHaveBeenCalled();
    expect(voice.filter.frequency.setTargetAtTime).toHaveBeenCalled();

    service.endScratchMonitor('A');

    expect((service as any).scratchTextures.A).toBeUndefined();
    expect(voice.source.stop).toHaveBeenCalled();
  });

  it('re-cues a parked deck inside a freshly engaged loop region', () => {
    const deck = service.getDeck('A');
    service.loadDeck('A', makeDeckBuffer());
    deck.pauseOffset = 90;

    service.setDeckLoopRegion('A', 30, 34);

    expect(deck.loopEnabled).toBe(true);
    expect(deck.loopStart).toBe(30);
    expect(deck.loopEnd).toBe(34);
    // The playhead has to land inside the region or the first press of play
    // never repeats anything.
    expect(deck.pauseOffset).toBe(30);
  });

  it('scales an engaged loop by half and double around its in-point', () => {
    const deck = service.getDeck('A');
    service.loadDeck('A', makeDeckBuffer());
    deck.pauseOffset = 10;
    service.setDeckLoopRegion('A', 10, 18);

    expect(service.scaleDeckLoop('A', 0.5)).toBe(true);
    expect(deck.loopStart).toBe(10);
    expect(deck.loopEnd).toBeCloseTo(14);

    expect(service.scaleDeckLoop('A', 2)).toBe(true);
    expect(deck.loopStart).toBe(10);
    expect(deck.loopEnd).toBeCloseTo(18);
  });

  it('refuses to scale a loop that is not engaged', () => {
    service.loadDeck('A', makeDeckBuffer());

    expect(service.scaleDeckLoop('A', 2)).toBe(false);
    expect(service.scaleDeckLoop('A', 0)).toBe(false);
  });
});
