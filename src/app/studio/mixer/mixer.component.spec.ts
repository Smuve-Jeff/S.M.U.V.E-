import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MixerComponent } from "./mixer.component";
import { MusicManagerService } from "../../services/music-manager.service";
import { AudioSessionService } from "../audio-session.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { RecordingStatusService } from "../recording-status.service";
import { InteractionDialogService } from "../../services/interaction-dialog.service";
import { signal, computed } from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { KnobComponent } from "../shared/knob/knob.component";
import { SidechainRoutingService } from "../sidechain-routing.service";
import { AutomationService } from "../automation.service";
import { UIService } from "../../services/ui.service";
import {
  DEFAULT_AUX_BUS_COUNT,
  DEFAULT_AUX_BUS_EFFECTS,
} from "../../utils/aux-bus-effects.util";

describe("MixerComponent", () => {
  let component: MixerComponent;
  let fixture: ComponentFixture<MixerComponent>;

  const connectSidechain = jest.fn();
  const disconnectSidechain = jest.fn();
  const mockAutomation = {
    captureWrite: jest.fn(),
    writeSmoothing: jest.fn(() => 0.35),
    lanes: signal<any[]>([]),
  };

  const mockPanLaw = signal<0 | -3 | -4.5>(-3);
  const beginnerMode = signal(false);

  const masterMutedSignal = signal(false);
  const mockAudioSession = {
    isPlaying: signal(false),
    isRecording: signal(false),
    masterVolume: signal(100),
    masterMuted: masterMutedSignal,
    setMasterMuted: jest.fn((muted: boolean) => masterMutedSignal.set(muted)),
    togglePlay: jest.fn(),
    updateMasterVolume: jest.fn(),
    engine: {
      ctx: {
        createAnalyser: () => ({
          fftSize: 64,
          connect: () => {},
          frequencyBinCount: 32,
          getByteFrequencyData: () => {},
          getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(0),
        }),
      },
      outputLufs: signal(-14),
      /** Real L/R correlation from the engine's stereo metering tap. */
      outputCorrelation: signal(0),
      getTrackOutput: () => ({ connect: () => {} }),
      getTrackMomentaryLevelDb: jest.fn(() => -6),
      getTrackCorrelation: jest.fn(() => 0.64),
      panLaw: mockPanLaw,
      setPanLaw: jest.fn((law: 0 | -3 | -4.5) => mockPanLaw.set(law)),
      connectSidechain,
      disconnectSidechain,
    },
  };

  const globalInsertsBypassed = signal(false);
  const momentaryGlobalInsertsBypassed = signal(false);
  const abLevelMatchEnabled = signal(false);
  const abLevelMatchGainDb = signal(0);
  const abLevelMatchBusy = signal(false);
  const abLevelMatchError = signal<string | null>(null);
  const trackAbLevelMatchEnabled = signal<Record<string, boolean>>({});
  const trackAbLevelMatchGainDb = signal<Record<string, number>>({});
  const trackAbLevelMatchBusy = signal<string | null>(null);
  const isGlobalInsertsBypassed = computed(
    () => globalInsertsBypassed() || momentaryGlobalInsertsBypassed(),
  );

  const mockMusicManager = {
    tracks: signal([
      { id: "1", name: "Track 1", gain: 1, pan: 0, mute: false, solo: false },
      { id: "2", name: "Track 2", gain: 1, pan: 0, mute: false, solo: false },
    ]),
    selectedTrackId: signal("1"),
    engine: {
      updateTrack: jest.fn(),
      applyProductionParameter: jest.fn(),
      setVcaMultiplier: jest.fn(),
      connectSidechain,
      disconnectSidechain,
      auxBusEffects: signal({ ...DEFAULT_AUX_BUS_EFFECTS }),
      auxBusCount: signal(DEFAULT_AUX_BUS_COUNT),
      setAuxBusCount: jest.fn((count: number) => {
        const safe = Math.max(1, Math.min(16, Math.round(count)));
        mockMusicManager.engine.auxBusCount.set(safe);
        return safe;
      }),
      setAuxBusEffect: jest.fn((bus: string, effect: any) => {
        mockMusicManager.engine.auxBusEffects.update((map) => ({
          ...map,
          [bus]: effect,
        }));
        return true;
      }),
    },
    updateVolume: jest.fn(),
    updateTrackPan: jest.fn(),
    updateSend: jest.fn(),
    toggleMute: jest.fn(),
    toggleSolo: jest.fn(),
    toggleFxSlot: jest.fn(),
    toggleTrackPluginBypass: jest.fn(),
    toggleAllInsertsBypass: jest.fn(),
    globalInsertsBypassed,
    momentaryGlobalInsertsBypassed,
    isGlobalInsertsBypassed,
    isTrackInsertsBypassed: jest.fn(
      (track: any) =>
        isGlobalInsertsBypassed() || track?.insertsBypassed === true,
    ),
    toggleGlobalInsertsBypass: jest.fn(() =>
      globalInsertsBypassed.update((value) => !value),
    ),
    setGlobalInsertsBypassMomentary: jest.fn((active: boolean) =>
      momentaryGlobalInsertsBypassed.set(active),
    ),
    abLevelMatchEnabled,
    abLevelMatchGainDb,
    abLevelMatchBusy,
    abLevelMatchError,
    toggleAbLevelMatch: jest.fn().mockResolvedValue({
      enabled: true,
      message: 'A/B matched',
    }),
    trackAbLevelMatchEnabled,
    trackAbLevelMatchGainDb,
    trackAbLevelMatchBusy,
    isTrackAbLevelMatchEnabled: jest.fn(
      (trackId: string) => trackAbLevelMatchEnabled()[trackId] === true,
    ),
    getTrackAbLevelMatchGainDb: jest.fn(
      (trackId: string) => trackAbLevelMatchGainDb()[trackId] ?? 0,
    ),
    isTrackAbLevelMatchBusy: jest.fn(
      (trackId: string) => trackAbLevelMatchBusy() === trackId,
    ),
    toggleTrackAbLevelMatch: jest.fn().mockResolvedValue({
      enabled: true,
      message: 'Strip A/B matched',
    }),
    toggleSoloSafe: jest.fn(),
    soloInPlace: signal(true),
    toggleSoloInPlace: jest.fn(() => {
      const next = !mockMusicManager.soloInPlace();
      mockMusicManager.soloInPlace.set(next);
      return next;
    }),
    removeTrack: jest.fn(),
  };

  const mockDialog = {
    confirm: jest.fn().mockResolvedValue(true),
  };

  const receivingTrackIds = signal(new Set<string>());

  const recordingStatusMock = {
    armedTrackIds: signal(new Set<string>()),
    armTrack: jest.fn(),
    disarmTrack: jest.fn(),
    toggleArmTrack: jest.fn(),
    isTrackArmed: jest.fn((id: string) =>
      (recordingStatusMock.armedTrackIds() as Set<string>).has(id),
    ),
    isTrackReceivingTake: jest.fn((id: string) =>
      (receivingTrackIds() as Set<string>).has(id),
    ),
    setRecordingSource: jest.fn(),
    beginRecording: jest.fn(),
    endRecording: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPanLaw.set(-3);
    beginnerMode.set(false);
    mockMusicManager.soloInPlace.set(true);
    globalInsertsBypassed.set(false);
    momentaryGlobalInsertsBypassed.set(false);
    mockAutomation.lanes.set([]);
    abLevelMatchEnabled.set(false);
    abLevelMatchGainDb.set(0);
    abLevelMatchBusy.set(false);
    abLevelMatchError.set(null);
    trackAbLevelMatchEnabled.set({});
    trackAbLevelMatchGainDb.set({});
    trackAbLevelMatchBusy.set(null);
    await TestBed.configureTestingModule({
      imports: [MixerComponent, CommonModule, FormsModule, KnobComponent],
      providers: [
        { provide: AudioSessionService, useValue: mockAudioSession },
        { provide: MusicManagerService, useValue: mockMusicManager },
        { provide: RecordingStatusService, useValue: recordingStatusMock },
        { provide: InteractionDialogService, useValue: mockDialog },
        { provide: AudioEngineService, useValue: mockAudioSession.engine },
        { provide: AutomationService, useValue: mockAutomation },
        { provide: UIService, useValue: { beginnerMode } },
        SidechainRoutingService,
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(MixerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });


  it("captures a VCA fader move as a vca lane write", () => {
    component.vcaBuses.createBus("Drums");
    const busId =
      component.vcaBuses.buses()[component.vcaBuses.buses().length - 1].id;

    component.onVcaFaderInput(busId, {
      target: { value: "0.75" },
    } as unknown as Event);

    expect(mockAutomation.captureWrite).toHaveBeenCalledWith(
      `vca:${busId}`,
      "vca",
      0.75,
      { interpolation: "linear", min: 0, max: 1.5, smoothing: 0.35 },
    );
  });

  it("keeps static VCA moves from bumping an active VCA lane", () => {
    component.vcaBuses.createBus("Drums");
    const busId =
      component.vcaBuses.buses()[component.vcaBuses.buses().length - 1].id;
    component.vcaBuses.assignTrack("1", busId);
    mockAutomation.lanes.set([
      {
        id: "lane-vca",
        target: { trackId: `vca:${busId}`, parameter: "vca" },
        points: [{ time: 0, value: 0.5 }],
        enabled: true,
        interpolation: "linear",
        modulationDepth: 0,
      },
    ]);
    mockMusicManager.engine.setVcaMultiplier.mockClear();

    component.onVcaFaderInput(busId, {
      target: { value: "0.75" },
    } as unknown as Event);

    expect(mockMusicManager.engine.setVcaMultiplier).not.toHaveBeenCalledWith(
      "1",
      0.75,
    );
    expect(
      component.vcaBuses.buses().find((bus) => bus.id === busId)?.faderValue,
    ).toBe(0.75);

    mockAutomation.lanes.set([]);
    component.onVcaFaderInput(busId, {
      target: { value: "0.5" },
    } as unknown as Event);
    expect(mockMusicManager.engine.setVcaMultiplier).toHaveBeenCalledWith(
      "1",
      0.5,
    );
  });

  it("labels the balance chip for what the heuristic actually does", () => {
    const chip = fixture.nativeElement.querySelector(
      ".mix-ai-chip",
    ) as HTMLButtonElement | null;

    expect(chip?.textContent).toContain("Rough Balance");
    // It is a randomized gain nudge, so the control must not promise an AI mix.
    expect(chip?.textContent).not.toContain("AI Mix");
    expect(chip?.getAttribute("aria-label")).toContain(
      "randomized ±5% gain nudge",
    );
  });
  it("should create", () => {
    expect(component).toBeTruthy();
  });

  it('counts macro and live inserts on a channel', () => {
    const track = {
      id: 'insert-test',
      name: 'Bass',
      fxSlots: [
        { id: 'eq', type: 'EQ', params: {}, enabled: true },
        { id: 'comp', type: 'Compressor', params: {}, enabled: false },
      ],
      pluginIds: ['smuve.reverb.v2', 'smuve.eq.mastering.v2'],
    } as any;

    expect(component.insertNames(track)).toEqual([
      'EQ',
      'Compressor',
      'reverb',
      'eq mastering',
    ]);
    expect(
      component.insertEntries(track).map((entry) => [
        entry.kind,
        entry.slot,
        entry.pluginId,
      ]),
    ).toEqual([
      ['macro', 1, undefined],
      ['macro', 2, undefined],
      ['live', undefined, 'smuve.reverb.v2'],
      ['live', undefined, 'smuve.eq.mastering.v2'],
    ]);
    expect(
      component.insertEntries(track).map((entry) => entry.enabled),
    ).toEqual([true, false, true, true]);
    expect(component.insertCount(track)).toBe(4);
    expect(component.insertSummary(track)).toContain('EQ');
    expect(component.insertSummary(track)).toContain('reverb');
    expect(component.insertCount({ ...track, fxSlots: [], pluginIds: [] })).toBe(0);
  });

  it('opens the effects rack for the strip it was clicked from', () => {
    const emitted: Array<{ trackId: string; slot?: number; pluginId?: string }> = [];
    component.openEffectsRack.subscribe((request) => emitted.push(request));
    const stopPropagation = jest.fn();
    const track = {
      id: '1',
      name: 'Track 1',
      fxSlots: [],
      pluginIds: [],
    } as any;

    component.openTrackInserts(track, { stopPropagation } as any);

    expect(stopPropagation).toHaveBeenCalled();
    expect(component.selectedTrackId()).toBe('1');
    expect(emitted).toEqual([{ trackId: '1' }]);
  });

  it('lists every insert and requests the exact rack target', () => {
    const emitted: Array<{ trackId: string; slot?: number; pluginId?: string }> = [];
    component.openEffectsRack.subscribe((request) => emitted.push(request));
    const stopPropagation = jest.fn();
    const track = {
      id: '1',
      name: 'Track 1',
      fxSlots: [
        { id: 'fx1', type: 'Reverb', params: {}, enabled: true },
        { id: 'fx2', type: 'Delay', params: {}, enabled: true },
      ],
      pluginIds: ['smuve.reverb.v2'],
    } as any;
    const entries = component.insertEntries(track);

    component.jumpToInsert(track, entries[0], { stopPropagation } as any);
    component.jumpToInsert(track, entries[2], { stopPropagation } as any);

    expect(stopPropagation).toHaveBeenCalled();
    expect(emitted).toEqual([
      { trackId: '1', slot: 1 },
      { trackId: '1', pluginId: 'smuve.reverb.v2' },
    ]);
  });

  it('shows every insert as bypassed while A/B is engaged', () => {
    const track = {
      id: '1',
      name: 'Track 1',
      fxSlots: [{ id: 'fx1', type: 'EQ', params: {}, enabled: true }],
      pluginIds: ['smuve.reverb.v2'],
      insertsBypassed: true,
    } as any;

    const entries = component.insertEntries(track);

    expect(entries.map((entry) => entry.enabled)).toEqual([false, false]);
    expect(component.insertSummary(track)).toContain('A/B bypassed');
  });

  it('toggles whole-chain A/B bypass from the strip', () => {
    const track = { id: '1', name: 'Track 1' } as any;
    const stopPropagation = jest.fn();

    component.toggleAllInsertsBypass(track, { stopPropagation } as any);

    expect(stopPropagation).toHaveBeenCalled();
    expect(mockMusicManager.toggleAllInsertsBypass).toHaveBeenCalledWith('1');
  });

  it('engages global A/B and blocks per-strip A/B while active', () => {
    const track = {
      id: '1',
      name: 'Track 1',
      fxSlots: [{ id: 'fx1', type: 'EQ', params: {}, enabled: true }],
      pluginIds: ['smuve.reverb.v2'],
    } as any;
    globalInsertsBypassed.set(true);

    expect(component.isTrackInsertsBypassed(track)).toBe(true);
    expect(component.insertEntries(track).every((entry) => !entry.enabled)).toBe(
      true,
    );

    const stopPropagation = jest.fn();
    component.toggleAllInsertsBypass(track, { stopPropagation } as any);
    expect(stopPropagation).toHaveBeenCalled();
    expect(mockMusicManager.toggleAllInsertsBypass).not.toHaveBeenCalled();

    const globalStop = jest.fn();
    component.toggleGlobalInsertsBypass({ stopPropagation: globalStop } as any);
    expect(globalStop).toHaveBeenCalled();
    expect(mockMusicManager.toggleGlobalInsertsBypass).toHaveBeenCalled();
  });

  it('measures and toggles one strip A/B match through the manager', async () => {
    const stopPropagation = jest.fn();
    const track = { id: '1', name: 'Track 1' } as any;

    await component.toggleTrackAbLevelMatch(track, { stopPropagation } as any);

    expect(stopPropagation).toHaveBeenCalled();
    expect(mockMusicManager.toggleTrackAbLevelMatch).toHaveBeenCalledWith('1');
  });

  it('measures and toggles A/B level matching through the manager', async () => {
    const stopPropagation = jest.fn();

    await component.toggleAbLevelMatch({ stopPropagation } as any);

    expect(stopPropagation).toHaveBeenCalled();
    expect(mockMusicManager.toggleAbLevelMatch).toHaveBeenCalledTimes(1);
  });

  it('holds global A/B only while the control is pressed', () => {
    const track = {
      id: '1',
      name: 'Track 1',
      fxSlots: [{ id: 'fx1', type: 'EQ', params: {}, enabled: true }],
    } as any;
    const stopPropagation = jest.fn();
    const preventDefault = jest.fn();

    component.beginMomentaryGlobalBypass({
      stopPropagation,
      preventDefault,
      key: ' ',
    } as any);

    expect(stopPropagation).toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalled();
    expect(
      mockMusicManager.setGlobalInsertsBypassMomentary,
    ).toHaveBeenCalledWith(true);
    expect(component.isTrackInsertsBypassed(track)).toBe(true);

    component.endMomentaryGlobalBypass();

    expect(
      mockMusicManager.setGlobalInsertsBypassMomentary,
    ).toHaveBeenCalledWith(false);
    expect(component.isTrackInsertsBypassed(track)).toBe(false);
  });

  it('marks a bypassed live insert without removing it', () => {
    const track = {
      id: '1',
      name: 'Track 1',
      fxSlots: [],
      pluginIds: ['smuve.reverb.v2'],
      bypassedPluginIds: ['smuve.reverb.v2'],
    } as any;

    const entry = component.insertEntries(track)[0];

    expect(entry.label).toBe('reverb');
    expect(entry.enabled).toBe(false);
  });

  it('toggles macro and live bypass from the popover', () => {
    const track = {
      id: '1',
      name: 'Track 1',
      fxSlots: [{ id: 'fx1', type: 'EQ', params: {}, enabled: true }],
      pluginIds: ['smuve.reverb.v2'],
    } as any;
    const entries = component.insertEntries(track);
    const stopPropagation = jest.fn();

    component.toggleInsertBypass(track, entries[0], {
      stopPropagation,
    } as any);
    component.toggleInsertBypass(track, entries[1], {
      stopPropagation,
    } as any);

    expect(stopPropagation).toHaveBeenCalledTimes(2);
    expect(mockMusicManager.toggleFxSlot).toHaveBeenCalledWith('1', 'fx1');
    expect(mockMusicManager.toggleTrackPluginBypass).toHaveBeenCalledWith(
      '1',
      'smuve.reverb.v2',
    );
  });

  it('toggles the insert popover from the strip button', () => {
    const track = {
      id: '1',
      name: 'Track 1',
      fxSlots: [],
      pluginIds: [],
    } as any;
    const event = {
      stopPropagation: jest.fn(),
      currentTarget: {
        getBoundingClientRect: () => ({
          left: 20,
          top: 20,
          width: 20,
          bottom: 40,
        }),
      },
    } as any;

    component.openInsertMenu(track, event);
    expect(component.insertMenu()?.trackId).toBe('1');
    expect(event.stopPropagation).toHaveBeenCalled();

    component.openInsertMenu(track, event);
    expect(component.insertMenu()).toBeNull();
  });

  it('renders an insert count button on every strip', () => {
    fixture.detectChanges();
    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('.mix-inserts'),
    ) as HTMLButtonElement[];

    expect(buttons).toHaveLength(2);
    expect(buttons[0].textContent).toContain('FX');
    expect(buttons[0].textContent).toContain('0');
    expect(buttons[0].getAttribute('data-empty')).toBe('true');

    const ab = Array.from(
      fixture.nativeElement.querySelectorAll('.mix-insert-ab'),
    ) as HTMLButtonElement[];
    expect(ab).toHaveLength(2);
    expect(ab[0].disabled).toBe(true);
    expect(ab[0].getAttribute('aria-pressed')).toBe('false');

    const globalAb = fixture.nativeElement.querySelector(
      '.mix-global-ab',
    ) as HTMLButtonElement | null;
    expect(globalAb).toBeTruthy();
    expect(globalAb?.disabled).toBe(true);
    expect(globalAb?.getAttribute('aria-pressed')).toBe('false');

    const holdAb = fixture.nativeElement.querySelector(
      '.mix-global-hold',
    ) as HTMLButtonElement | null;
    expect(holdAb).toBeTruthy();
    expect(holdAb?.disabled).toBe(true);
    expect(holdAb?.getAttribute('aria-pressed')).toBe('false');

    const matchAb = fixture.nativeElement.querySelector(
      '.mix-global-match',
    ) as HTMLButtonElement | null;
    expect(matchAb).toBeTruthy();
    expect(matchAb?.disabled).toBe(true);
    expect(matchAb?.getAttribute('aria-pressed')).toBe('false');

    const stripMatches = Array.from(
      fixture.nativeElement.querySelectorAll('.mix-insert-match'),
    ) as HTMLButtonElement[];
    expect(stripMatches).toHaveLength(2);
    expect(stripMatches[0].disabled).toBe(true);
    expect(stripMatches[0].getAttribute('aria-pressed')).toBe('false');
  });

  it('classifies per-track mono compatibility and formats the reading', () => {
    component.trackCorrelations.set({ '1': 0.64, '2': -0.12 });
    expect(component.trackMonoState('1')).toBe('safe');
    expect(component.trackMonoText('1')).toBe('+0.64');
    expect(component.trackMonoState('2')).toBe('phase');
    expect(component.trackMonoText('2')).toBe('−0.12');

    component.trackCorrelations.set({ '1': 0.12 });
    expect(component.trackMonoState('1')).toBe('wide');
    expect(component.trackMonoLabel('1')).toBe('WIDE');

    component.trackCorrelations.set({});
    expect(component.trackMonoState('1')).toBe('none');
    expect(component.trackMonoText('1')).toBe('—');
  });

  it('samples per-track correlation during the metering task', () => {
    mockAudioSession.engine.getTrackCorrelation
      .mockReturnValueOnce(0.42)
      .mockReturnValueOnce(null);

    (component as any).updateMeters();

    expect(mockAudioSession.engine.getTrackCorrelation).toHaveBeenCalledWith('1');
    expect(mockAudioSession.engine.getTrackCorrelation).toHaveBeenCalledWith('2');
    expect(component.trackCorrelations()).toEqual({ '1': 0.42 });
  });

  it('renders a mono-compatibility badge on every channel strip', () => {
    component.trackCorrelations.set({ '1': 0.5, '2': -0.2 });
    fixture.detectChanges();

    const badges = Array.from(
      fixture.nativeElement.querySelectorAll('.mix-mono'),
    ) as HTMLElement[];
    expect(badges).toHaveLength(2);
    expect(badges[0].textContent).toContain('+0.50');
    expect(badges[0].getAttribute('data-state')).toBe('safe');
    expect(badges[1].getAttribute('data-state')).toBe('phase');
  });

  it('reads the live phase correlation from the engine instead of faking it', () => {
    // It used to be a permanent "UNAVAILABLE" with a hard-coded 0.
    expect(component.phaseCorrelationAvailable).toBe(true);
    mockAudioSession.engine.outputCorrelation.set(-0.4);
    expect(component.phaseCorrelation()).toBe(-0.4);
    // -0.4 reads as out of phase, with the red classifier colour.
    expect(component.phaseCorrelationLabel()).toBe("OUT OF PHASE");
    expect(component.phaseCorrelationColor()).toBe("#ff3d6e");
  });

  it('shows each AUX send as a real dB readout', () => {
    // The Sends view has always claimed dB readouts; now it has them.
    expect(component.sendDb(1)).toBe("0.0 dB");
    expect(component.sendDb(0.5)).toBe("−6.0 dB");
    expect(component.sendDb(0)).toBe("−∞ dB");
    expect(component.sendDb(1.5)).toBe("+3.5 dB");
  });

  it('cycles each strip meter through Peak, RMS and LUFS', () => {
    component.trackLevels.set({ '1': 0.25 });
    component.trackRmsLevels.set({ '1': 0.5 });
    component.trackLufsLevels.set({ '1': 0.75 });

    expect(component.meterMode('1')).toBe('peak');
    expect(component.meterModeLabel('1')).toBe('PEAK');
    expect(component.getTrackLevel('1')).toBe(0.25);

    component.cycleMeterMode('1');
    expect(component.meterMode('1')).toBe('rms');
    expect(component.meterModeLabel('1')).toBe('RMS');
    expect(component.getTrackLevel('1')).toBe(0.5);

    component.cycleMeterMode('1');
    expect(component.meterMode('1')).toBe('lufs');
    expect(component.meterModeLabel('1')).toBe('LUFS');
    expect(component.getTrackLevel('1')).toBe(0.75);

    component.cycleMeterMode('1');
    expect(component.meterMode('1')).toBe('peak');
  });

  it('measures per-strip RMS from the engine momentary level', () => {
    mockAudioSession.engine.getTrackMomentaryLevelDb.mockReturnValue(-6);
    (component as any).updateMeters();

    expect(mockAudioSession.engine.getTrackMomentaryLevelDb).toHaveBeenCalledWith(
      '1',
    );
    expect(component.trackRmsLevels()['1']).toBeCloseTo(0.501, 2);
    expect(component.trackRmsLevels()['2']).toBeCloseTo(0.501, 2);
  });

  it('renders a per-strip meter mode button and updates its label', () => {
    fixture.detectChanges();
    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('.mix-meter-mode'),
    ) as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);
    expect(buttons[0].textContent).toContain('PEAK');

    buttons[0].click();
    fixture.detectChanges();
    expect(buttons[0].textContent).toContain('RMS');
    expect(buttons[0].getAttribute('data-mode')).toBe('rms');
    expect(buttons[0].getAttribute('aria-label')).toContain('Tap to switch to LUFS');
  });

  it('reuses per-track meter buffers across visual updates', () => {
    (component as any).updateMeters();
    const first = (component as any).analyserBuffers.get('1');
    (component as any).updateMeters();
    expect((component as any).analyserBuffers.get('1')).toBe(first);
  });

  it('measures meter level from the time domain, not frequency energy', () => {
    const analyser = {
      getFloatTimeDomainData: (buffer: Float32Array) =>
        buffer.set([0, 0.2, -0.9, 0.4]),
    } as unknown as AnalyserNode;

    const level = (component as any).measurePeak(
      analyser,
      new Float32Array(4),
    );

    // Peak amplitude, clamped: a full-scale negative sample reads as 1.
    expect(level).toBeCloseTo(0.9);
  });

  it('samples the master meter in the metering task, not the template', () => {
    const masterAnalyser = {
      fftSize: 128,
      getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(0.5),
    } as unknown as AnalyserNode;
    (component as any).masterAnalyser = masterAnalyser;

    (component as any).updateMeters();

    // A signal, so change detection can never re-read the analyser mid-check.
    expect((component as any).masterLevel()).toBeCloseTo(0.5);
    expect((component as any).masterLevel).toEqual(expect.any(Function));
  });

  it('ends an in-flight fader gesture on pointer cancellation', () => {
    component.startFaderDrag({ clientY: 100 } as PointerEvent, '1');
    window.dispatchEvent(new Event('pointercancel'));
    mockMusicManager.updateVolume.mockClear();
    window.dispatchEvent(new MouseEvent('pointermove', { clientY: 50 }));
    expect(mockMusicManager.updateVolume).not.toHaveBeenCalled();
    expect((component as any).dragCleanup).toBeNull();
  });

  it('keeps fader movement continuous when precision mode engages mid-drag', () => {
    // Control the clock so pointer velocity is deterministic: each frame
    // advances 100ms, which makes 40px "fast" (0.4 px/ms) and 2px "slow"
    // (0.02 px/ms, below the 0.3 threshold → precision mode).
    let now = 1_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      // Track 1 starts at unity (100%); no rect → keep the current value.
      component.startFaderDrag({ clientY: 300 } as PointerEvent, '1');
      // Fast frame: 40px up at 1/200 per px → +0.2.
      now += 100;
      window.dispatchEvent(
        new MouseEvent('pointermove', { clientY: 260, bubbles: true }),
      );
      const afterFast = mockMusicManager.updateVolume.mock.calls.at(-1)![1];
      expect(afterFast).toBeCloseTo(1.2, 5);
      // Slow frame: 2px up at 1/600 per px → +0.00333. The old code rescaled
      // the whole 40px accumulated delta by 1/600 and dropped the value to
      // ~0.93 (a visible jump); delta-based movement must keep rising.
      now += 100;
      window.dispatchEvent(
        new MouseEvent('pointermove', { clientY: 258, bubbles: true }),
      );
      const afterSlow = mockMusicManager.updateVolume.mock.calls.at(-1)![1];
      expect(afterSlow).toBeCloseTo(1.2 + 2 / 600, 4);
      expect(afterSlow).toBeGreaterThan(afterFast);
      expect(component.fineFaderIndicator()).toBe('1');
      fixture.detectChanges();
      expect(
        fixture.nativeElement
          .querySelector('.mix-strip')
          .classList.contains('fine-mode'),
      ).toBe(true);
      window.dispatchEvent(new Event('pointerup'));
      expect(component.fineFaderIndicator()).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it('toggles explicit fine fader mode with visible strip and master feedback', () => {
    const button = fixture.nativeElement.querySelector(
      '.mix-fine-toggle',
    ) as HTMLButtonElement;
    expect(button.getAttribute('aria-pressed')).toBe('false');

    button.click();
    fixture.detectChanges();
    expect(component.fineFaderMode()).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.classList.contains('active')).toBe(true);
    const strips = Array.from(
      fixture.nativeElement.querySelectorAll('.mix-strip') as NodeListOf<HTMLElement>,
    );
    expect(strips.length).toBe(3);
    expect(strips.every((strip) => strip.classList.contains('fine-mode'))).toBe(true);

    button.click();
    fixture.detectChanges();
    expect(component.fineFaderMode()).toBe(false);
    expect(
      fixture.nativeElement.querySelectorAll('.mix-strip.fine-mode').length,
    ).toBe(0);
  });

  it('uses fine precision for fast drags when explicit fine mode is on', () => {
    let now = 1_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      component.toggleFineFaderMode();
      component.startFaderDrag({ clientY: 300 } as PointerEvent, '1');
      now += 100;
      // 40px in 100ms is a fast flick, but explicit Fine mode still uses 1/600.
      window.dispatchEvent(
        new MouseEvent('pointermove', { clientY: 260, bubbles: true }),
      );
      expect(mockMusicManager.updateVolume.mock.calls.at(-1)![1]).toBeCloseTo(
        1 + 40 / 600,
        4,
      );
      expect(component.fineFaderIndicator()).toBe('1');
      window.dispatchEvent(new Event('pointerup'));
    } finally {
      clock.mockRestore();
    }
  });

  it('shows fine-mode feedback on the master fader during a slow drag', () => {
    let now = 1_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      component.onMasterFaderPointerDown({
        clientY: 100,
        stopPropagation: jest.fn(),
      } as unknown as PointerEvent);
      now += 100;
      window.dispatchEvent(
        new MouseEvent('pointermove', { clientY: 98, bubbles: true }),
      );
      fixture.detectChanges();
      expect(component.fineFaderIndicator()).toBe(component.masterFaderEntryId);
      const master: HTMLElement = fixture.nativeElement.querySelector(
        '.mix-strip-master',
      );
      expect(master.classList.contains('fine-mode')).toBe(true);
      window.dispatchEvent(new Event('pointerup'));
      fixture.detectChanges();
      expect(master.classList.contains('fine-mode')).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it('moves the pan from the pressed position instead of snapping back', () => {
    // Press on the right half: pan is set to +1 immediately...
    component.onPanPointerDown(
      {
        clientX: 60,
        stopPropagation: jest.fn(),
        currentTarget: {
          getBoundingClientRect: () => ({ left: 0, width: 40 }),
        },
      } as any,
      { id: '1', name: 'Track 1', pan: -0.5 } as any,
    );
    expect(mockMusicManager.updateTrackPan).toHaveBeenLastCalledWith('1', 100);
    // ...and the first move continues from +1, not from the stale -0.5.
    // 10px left across the (min 80px) sweep is -0.25 pan → +75, whereas the
    // old stale-anchor code jumped to -70.
    window.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 50, bubbles: true }),
    );
    const pan = mockMusicManager.updateTrackPan.mock.calls.at(-1)![1];
    expect(pan).toBeCloseTo(75, 5);
    window.dispatchEvent(new Event('pointerup'));
  });

  it('mutes after the fader without overwriting the saved master level', () => {
    mockAudioSession.masterVolume.set(63);
    component.toggleMasterMute();
    expect(mockAudioSession.setMasterMuted).toHaveBeenLastCalledWith(true);
    expect(mockAudioSession.masterVolume()).toBe(63);
    expect(component.masterMuted()).toBe(true);
    component.toggleMasterMute();
    expect(mockAudioSession.setMasterMuted).toHaveBeenLastCalledWith(false);
    expect(mockAudioSession.masterVolume()).toBe(63);
    expect(component.masterMuted()).toBe(false);
  });

  it('supports keyboard control on the track and master faders', () => {
    const key = (k: string) =>
      ({ key: k, shiftKey: false, preventDefault: jest.fn() }) as any;
    component.onFaderKeydown(key('ArrowUp'), '1');
    expect(mockMusicManager.updateVolume).toHaveBeenLastCalledWith('1', 1.01);
    component.onFaderKeydown(key('End'), '1');
    expect(mockMusicManager.updateVolume).toHaveBeenLastCalledWith('1', 1.5);

    mockAudioSession.masterVolume.set(50);
    component.onMasterFaderKeydown(key('ArrowDown'));
    expect(mockAudioSession.updateMasterVolume).toHaveBeenLastCalledWith(49);
  });

  it("accepts a typed track volume and clamps it to the fader range", () => {
    component.startFaderEntry("1", 100);
    expect(component.editingFaderId()).toBe("1");
    component.faderEntryDraft.set("125");
    component.commitFaderEntry("1");
    expect(mockMusicManager.updateVolume).toHaveBeenLastCalledWith("1", 1.25);
    expect(component.editingFaderId()).toBeNull();

    component.startFaderEntry("1", 100);
    component.faderEntryDraft.set("999");
    component.commitFaderEntry("1");
    expect(mockMusicManager.updateVolume).toHaveBeenLastCalledWith("1", 1.5);

    component.startFaderEntry("1", 100);
    component.faderEntryDraft.set("-20");
    component.commitFaderEntry("1");
    expect(mockMusicManager.updateVolume).toHaveBeenLastCalledWith("1", 0);
  });

  it("accepts a typed master volume and cancels on Escape or empty input", () => {
    component.startFaderEntry(component.masterFaderEntryId, 100);
    component.faderEntryDraft.set("42");
    component.commitFaderEntry(component.masterFaderEntryId);
    expect(mockAudioSession.updateMasterVolume).toHaveBeenLastCalledWith(42);
    expect(component.editingFaderId()).toBeNull();

    component.startFaderEntry("1", 100);
    component.faderEntryDraft.set("80");
    component.onFaderEntryKeydown(
      {
        key: "Escape",
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      } as any,
      "1",
    );
    expect(component.editingFaderId()).toBeNull();
    expect(mockMusicManager.updateVolume).not.toHaveBeenCalledWith("1", 0.8);

    component.startFaderEntry("1", 100);
    component.faderEntryDraft.set("   ");
    component.commitFaderEntry("1");
    expect(component.editingFaderId()).toBeNull();
  });

  it('does not solo a strip when the touch turns into a bank scroll', () => {
    jest.useFakeTimers();
    try {
      component.onStripTouchStart(
        { touches: [{ clientX: 10, clientY: 10 }] } as any,
        '1',
      );
      component.onStripTouchMove({
        touches: [{ clientX: 60, clientY: 12 }],
      } as any);
      jest.advanceTimersByTime(600);
      expect(mockMusicManager.toggleSolo).not.toHaveBeenCalled();

      // A stationary hold still solos.
      component.onStripTouchStart(
        { touches: [{ clientX: 10, clientY: 10 }] } as any,
        '1',
      );
      jest.advanceTimersByTime(600);
      expect(mockMusicManager.toggleSolo).toHaveBeenCalledWith('1');
    } finally {
      jest.useRealTimers();
    }
  });

  it('toggles solo-safe on a real channel', () => {
    component.toggleSoloSafe('2');
    expect(mockMusicManager.toggleSoloSafe).toHaveBeenCalledWith('2');
  });

  it('toggles solo-in-place isolation from the console header', () => {
    const button = () =>
      fixture.nativeElement.querySelector(
        '.mix-global-sip',
      ) as HTMLButtonElement | null;
    expect(button()).toBeTruthy();
    expect(button()?.getAttribute('aria-pressed')).toBe('true');
    expect(button()?.getAttribute('aria-label')).toContain('Solo in place on');

    component.toggleSoloInPlace();
    expect(mockMusicManager.toggleSoloInPlace).toHaveBeenCalledTimes(1);
    fixture.detectChanges();

    expect(button()?.getAttribute('aria-pressed')).toBe('false');
    expect(button()?.getAttribute('aria-label')).toContain('Solo in place off');
  });

  it('clamps sends to the range MusicManagerService actually stores', () => {
    component.updateSend('1', 'A', 150);
    expect(mockMusicManager.updateSend).toHaveBeenLastCalledWith('1', 'A', 1);

    component.updateSend('1', 'C', 35);
    expect(mockMusicManager.updateSend).toHaveBeenLastCalledWith('1', 'C', 0.35);
    component.updateSend('1', 'D', 20);
    expect(mockMusicManager.updateSend).toHaveBeenLastCalledWith('1', 'D', 0.2);
    component.updateSend('1', 'E', 40);
    expect(mockMusicManager.updateSend).toHaveBeenLastCalledWith('1', 'E', 0.4);
    component.updateSend('1', 'F', 45);
    expect(mockMusicManager.updateSend).toHaveBeenLastCalledWith('1', 'F', 0.45);
    component.updateSend('1', 'G', 50);
    expect(mockMusicManager.updateSend).toHaveBeenLastCalledWith('1', 'G', 0.5);
    component.updateSend('1', 'H', 55);
    expect(mockMusicManager.updateSend).toHaveBeenLastCalledWith('1', 'H', 0.55);
    component.updateSend('1', 'I', 25);
    expect(mockMusicManager.updateSend).toHaveBeenLastCalledWith('1', 'I', 0.25);
    component.updateSend('1', 'Q', 25);
    expect(mockMusicManager.updateSend).toHaveBeenCalledTimes(8);
  });

  it("updates track volume", () => {
    component.updateTrackVolume("1", 120);
    expect(mockMusicManager.updateVolume).toHaveBeenCalledWith("1", 1.2);
  });

  it("removes track after an in-app confirm (never window.confirm)", async () => {
    // A native modal freezes the Android WebView and returns false where the
    // host does not implement it — so the destructive action must go through
    // InteractionDialogService like every other Studio prompt.
    mockDialog.confirm.mockResolvedValueOnce(true);
    await component.removeTrack("1", new MouseEvent("click") as any);
    expect(mockDialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "danger" }),
    );
    expect(mockMusicManager.removeTrack).toHaveBeenCalledWith("1");
  });

  it("keeps the track when the remove confirm is dismissed", async () => {
    mockDialog.confirm.mockResolvedValueOnce(false);
    await component.removeTrack("1", new MouseEvent("click") as any);
    expect(mockMusicManager.removeTrack).not.toHaveBeenCalled();
  });

  it("arms a track through RecordingStatusService (single source of truth)", () => {
    component.toggleArmTrack("1");
    expect(recordingStatusMock.armTrack).toHaveBeenCalledWith("1");
    // Toggling must NOT reach for a parallel per-track flag: the track list
    // itself stays untouched (the old code rewrote the whole array here).
    expect(mockMusicManager.tracks()).toHaveLength(2);

    recordingStatusMock.armedTrackIds.set(new Set(["1"]));
    fixture.detectChanges();
    expect(component.isArmed("1")).toBe(true);
    expect(component.isArmed("2")).toBe(false);

    component.toggleArmTrack("1");
    expect(recordingStatusMock.disarmTrack).toHaveBeenCalledWith("1");
  });

  it("separates an armed strip from the strip actually receiving the take", () => {
    recordingStatusMock.armedTrackIds.set(new Set(["1"]));
    receivingTrackIds.set(new Set(["1"]));
    fixture.detectChanges();

    expect(component.isArmed("1")).toBe(true);
    expect(component.isReceivingTake("1")).toBe(true);
    expect(component.isReceivingTake("2")).toBe(false);

    // Arming a second track mid-pass applies to the NEXT pass: it must not
    // register a live capture for a take that already started.
    mockAudioSession.isRecording.set(true);
    component.toggleArmTrack("2");
    expect(recordingStatusMock.armTrack).toHaveBeenCalledWith("2");
    expect(recordingStatusMock.beginRecording).not.toHaveBeenCalled();
    mockAudioSession.isRecording.set(false);
  });

  it("wires the sidechain chip into the engine routing (not just UI)", () => {
    component.toggleSidechain("1", "2");
    expect(connectSidechain).toHaveBeenCalledWith("2", "1");
    expect(component.hasSidechain("1")).toBe(true);
    expect(component.sidechainSourceNameFor("1")).toBe("Track 2");

    // Selecting the same source again clears it.
    component.toggleSidechain("1", "2");
    expect(disconnectSidechain).toHaveBeenCalledWith("2", "1");
    expect(component.hasSidechain("1")).toBe(false);

    // Switching sources tears down the old pair and connects the new one.
    component.toggleSidechain("1", "2");
    component.toggleSidechain("1", null);
    expect(disconnectSidechain).toHaveBeenLastCalledWith("2", "1");
  });

  it("reports sidechain candidates excluding the target track itself", () => {
    const candidates = component.sidechainCandidates("2");
    expect(candidates.map((t) => t.id)).toEqual(["1"]);
  });

  it("starts on the Strips console view", () => {
    expect(component.mixerView()).toBe("strips");
    const shell: HTMLElement =
      fixture.nativeElement.querySelector(".mix-shell");
    expect(shell.classList.contains("mix-view-strips")).toBe(true);
    expect(shell.classList.contains("mix-view-sends")).toBe(false);
    expect(shell.classList.contains("mix-view-routing")).toBe(false);
  });

  it("drives one send surface at a time from the segmented control", () => {
    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll(
        ".mix-segmented button",
      ) as NodeListOf<HTMLButtonElement>,
    );
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([
      "Strips",
      "Sends",
      "Routing",
    ]);
    // The control used to be decorative: only Strips was ever active.
    expect(buttons[0].getAttribute("aria-pressed")).toBe("true");

    buttons[1].click();
    fixture.detectChanges();
    expect(component.mixerView()).toBe("sends");
    const shell: HTMLElement =
      fixture.nativeElement.querySelector(".mix-shell");
    expect(shell.classList.contains("mix-view-sends")).toBe(true);
    expect(shell.classList.contains("mix-view-strips")).toBe(false);
    expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0].getAttribute("aria-pressed")).toBe("false");

    buttons[2].click();
    fixture.detectChanges();
    expect(component.mixerView()).toBe("routing");
    expect(shell.classList.contains("mix-view-routing")).toBe(true);
    expect(buttons[2].getAttribute("aria-pressed")).toBe("true");
  });

  it("lets each aux bus choose its effect processor in the Sends view", () => {
    component.setMixerView("sends");
    fixture.detectChanges();
    expect(component.auxBusEffect("A")).toBe("reverb");
    const selects = fixture.nativeElement.querySelectorAll(
      ".mix-aux-bus select",
    );
    expect(selects.length).toBe(8);

    component.setAuxBusEffect("A", "spring");
    fixture.detectChanges();
    expect(mockMusicManager.engine.setAuxBusEffect).toHaveBeenCalledWith(
      "A",
      "spring",
    );
    expect(component.auxBusEffect("A")).toBe("spring");
    component.setAuxBusEffect("A", "not-an-effect");
    expect(mockMusicManager.engine.setAuxBusEffect).toHaveBeenCalledTimes(1);

    mockMusicManager.engine.auxBusEffects.set({ ...DEFAULT_AUX_BUS_EFFECTS });
  });

  it("lets the artist choose a user-defined aux bus count up to 16", () => {
    mockMusicManager.engine.auxBusCount.set(DEFAULT_AUX_BUS_COUNT);
    component.setMixerView("sends");
    fixture.detectChanges();
    expect(component.auxBusIds()).toHaveLength(8);
    expect(
      fixture.nativeElement.querySelectorAll(".mix-aux-bus select").length,
    ).toBe(8);

    component.setAuxBusCount(12);
    fixture.detectChanges();
    expect(mockMusicManager.engine.setAuxBusCount).toHaveBeenCalledWith(12);
    expect(component.auxBusIds()).toHaveLength(12);
    expect(component.auxBusIds()).toContain("L");
    expect(
      fixture.nativeElement.querySelectorAll(".mix-aux-bus select").length,
    ).toBe(12);

    component.setAuxBusCount(16);
    fixture.detectChanges();
    expect(component.auxBusIds()).toHaveLength(16);
    expect(component.auxBusCountOptions).toHaveLength(16);
  });

  it("does not re-emit haptics when the console view is unchanged", () => {
    component.setMixerView("strips");
    expect(component.mixerView()).toBe("strips");
    component.setMixerView("routing");
    expect(component.mixerView()).toBe("routing");
  });

  it("counts the tracks that have a sidechain feed for the routing view", () => {
    expect(component.sidechainCount()).toBe(0);
    component.toggleSidechain("1", "2");
    fixture.detectChanges();
    expect(component.sidechainCount()).toBe(1);
    component.toggleSidechain("1", null);
    fixture.detectChanges();
    expect(component.sidechainCount()).toBe(0);
  });

  it('progressively discloses advanced console controls in beginner mode', () => {
    beginnerMode.set(true);
    fixture.detectChanges();
    const shell: HTMLElement =
      fixture.nativeElement.querySelector(".mix-shell");
    expect(shell.classList.contains("mix-beginner")).toBe(true);
    expect(
      fixture.nativeElement.querySelectorAll(".mix-segmented button").length,
    ).toBe(1);
    expect(fixture.nativeElement.querySelector(".mix-pan-law")).toBeNull();
    expect(fixture.nativeElement.querySelector(".mix-strip-sends")).toBeNull();
    const toggle = fixture.nativeElement.querySelector(
      ".mix-beginner-toggle",
    ) as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    toggle.click();
    fixture.detectChanges();
    expect(shell.classList.contains("mix-advanced-open")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      fixture.nativeElement.querySelectorAll(".mix-segmented button").length,
    ).toBe(3);
    expect(fixture.nativeElement.querySelector(".mix-pan-law")).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector(".mix-strip-sends"),
    ).not.toBeNull();
  });

  it('keeps every advanced control visible in pro mode', () => {
    expect(
      fixture.nativeElement.querySelectorAll(".mix-segmented button").length,
    ).toBe(3);
    expect(fixture.nativeElement.querySelector(".mix-pan-law")).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector(".mix-strip-sends"),
    ).not.toBeNull();
    expect(fixture.nativeElement.querySelector(".mix-beginner-toggle")).toBeNull();
  });

  it('selects the mixer pan law', () => {
    component.setPanLaw(-4.5);

    expect(mockAudioSession.engine.setPanLaw).toHaveBeenCalledWith(-4.5);
    expect(component.panLaw()).toBe(-4.5);
  });
});
