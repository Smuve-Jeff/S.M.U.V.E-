import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AutomationCurveEditorComponent } from './automation-curve-editor.component';
import { AutomationService } from '../automation.service';
import { AudioEngineService } from '../../services/audio-engine.service';

describe('AutomationCurveEditorComponent', () => {
  let fixture: ComponentFixture<AutomationCurveEditorComponent>;
  let component: AutomationCurveEditorComponent;
  let automation: AutomationService;

  // 4/4 by default; tests can splice in a mid-song meter change.
  let meterChanges: { step: number; span: number }[] = [{ step: 0, span: 16 }];
  const spanAt = (step: number) => {
    let span = 16;
    for (const change of meterChanges) if (change.step <= step) span = change.span;
    return span;
  };
  const barAtStep = (step: number) => {
    let bar = 0;
    let start = 0;
    while (start + spanAt(start) <= step) {
      start += spanAt(start);
      bar++;
    }
    return bar;
  };
  const stepAtBar = (bar: number) => {
    let start = 0;
    for (let index = 0; index < bar; index++) start += spanAt(start);
    return start;
  };
  const barPositionAtStep = (step: number) => {
    const bar = barAtStep(step);
    const start = stepAtBar(bar);
    const next = stepAtBar(bar + 1);
    return bar + (step - start) / Math.max(1, next - start);
  };
  const engineMock = {
    applyProductionParameter: jest.fn(),
    barPositionAtStep,
    stepAtBar,
    // 120 BPM: one 16th-note step is 0.125 seconds.
    secondsBetweenSteps: (start: number, end: number) =>
      Math.max(0, end - start) * 0.125,
  };

  beforeEach(async () => {
    meterChanges = [{ step: 0, span: 16 }];
    await TestBed.configureTestingModule({
      imports: [AutomationCurveEditorComponent],
      providers: [
        AutomationService,
        { provide: AudioEngineService, useValue: engineMock },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AutomationCurveEditorComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('barWidth', 100);
    fixture.componentRef.setInput('totalBars', 4);
    automation = TestBed.inject(AutomationService);
  });

  it('filters lanes to the given track', () => {
    automation.addLane('t1', 'volume');
    automation.addLane('t2', 'pan');
    fixture.componentRef.setInput('trackId', 't1');
    expect(component.lanes().map((l) => l.target.trackId)).toEqual(['t1']);

    fixture.componentRef.setInput('trackId', null);
    expect(component.lanes().length).toBe(2);
  });

  it('filters the lane picker to automated parameters', () => {
    fixture.componentRef.setInput('trackId', 't1');
    automation.addLane('t1', 'volume');

    expect(component.pickerParameters()).toContain('pan');

    component.toggleOnlyAutomated();
    expect(component.onlyAutomated()).toBe(true);
    expect(component.pickerParameters()).toEqual(['volume']);

    component.toggleOnlyAutomated();
    expect(component.pickerParameters()).toContain('pan');
  });

  it('does not add a lane when the automated filter has no matches', () => {
    fixture.componentRef.setInput('trackId', 't1');
    automation.addLane('t1', 'volume');
    component.toggleOnlyAutomated();

    fixture.componentRef.setInput('trackId', 't2');
    expect(component.pickerParameters()).toEqual([]);
    const before = automation.lanes().length;
    component.addLane();
    expect(automation.lanes().length).toBe(before);
  });

  it('offers bus tracks as automation targets', () => {
    fixture.componentRef.setInput('trackId', 't1');
    fixture.componentRef.setInput('tracks', [
      { id: 't1', name: 'Lead', type: 'midi' },
      { id: 'bus-1', name: 'Drum Bus', type: 'bus' },
    ]);

    component.setTarget({ target: { value: 'bus-1' } } as unknown as Event);
    component.addParameter.set('cutoff');
    component.addLane();

    expect(component.activeTargetId()).toBe('bus-1');
    expect(component.parametersForTarget()).toEqual(['volume', 'pan']);
    const lane = automation.lanes()[0];
    expect(lane.target.trackId).toBe('bus-1');
    expect(lane.target.parameter).toBe('volume');
  });

  it('offers enabled FX-slot plugin parameters as lane targets', () => {
    fixture.componentRef.setInput('trackId', 't1');
    fixture.componentRef.setInput('tracks', [
      {
        id: 't1',
        name: 'Vocal',
        type: 'audio',
        fxSlots: [
          { type: 'Reverb', enabled: true },
          { type: 'Compressor', enabled: false },
        ],
      },
    ]);

    expect(component.parametersForTarget()).toContain(
      'plugin:smuve.reverb.v1:wet',
    );
    expect(component.parametersForTarget()).not.toContain(
      'plugin:smuve.compressor.v1:ratio',
    );
  });

  it('offers master and aux return automation targets', () => {
    fixture.componentRef.setInput('trackId', 't1');

    component.setTarget({ target: { value: 'master' } } as unknown as Event);
    expect(component.parametersForTarget()).toContain('volume');
    expect(component.parametersForTarget()).toContain('compressorThreshold');
    expect(component.parametersForTarget()).toContain('band1Threshold');
    expect(component.parametersForTarget()).toContain('band5Ratio');
    expect(component.parametersForTarget()).toContain('band1Attack');
    expect(component.parametersForTarget()).toContain('band5Release');
    component.addLane();
    expect(automation.lanes()[0].target.trackId).toBe('master');

    component.setTarget({ target: { value: 'aux:reverb' } } as unknown as Event);
    component.addLane();
    expect(automation.lanes()[1].target).toEqual({
      trackId: 'aux:reverb',
      parameter: 'volume',
      min: undefined,
      max: undefined,
    });
  });

  it('offers VCA buses as automation targets', () => {
    fixture.componentRef.setInput('trackId', 't1');
    fixture.componentRef.setInput('vcaTargets', [
      { id: 'vca-1', name: 'Drum Group' },
    ]);

    component.setTarget({ target: { value: 'vca:vca-1' } } as unknown as Event);
    component.addLane();

    expect(component.parametersForTarget()).toEqual(['vca']);
    const lane = automation.lanes()[0];
    expect(lane.target.trackId).toBe('vca:vca-1');
    expect(lane.target.parameter).toBe('vca');
  });

  it('adds a lane for the selected parameter and marks it selected', () => {
    fixture.componentRef.setInput('trackId', 't1');
    component.addParameter.set('cutoff');
    component.addLane();

    const lane = component.lanes()[0];
    expect(lane.target.parameter).toBe('cutoff');
    expect(lane.interpolation).toBe('smooth');
    expect(component.selectedLaneId()).toBe(lane.id);

    // Without a track selection there is nothing to attach a lane to.
    fixture.componentRef.setInput('trackId', null);
    component.addLane();
    expect(automation.lanes().length).toBe(1);
  });

  it('converts lane-local pixels into time/value keyframes in seconds', () => {
    const lane = automation.ensureLane('t1', 'volume', { min: 0, max: 1 });
    component.addPointAt(lane, 50, component.laneHeight / 2);

    const point = automation.lanes()[0].points[0];
    // barWidth 100px = 1 bar = 16 steps = 2 s → x=50px is 1 s.
    expect(point.time).toBeCloseTo(1, 3);
    // y at mid-height is value 0.5 on a 0–1 range.
    expect(point.value).toBeCloseTo(0.5, 2);
  });

  it('stores stereoWidth keyframes in seconds and draws them on the bar grid', () => {
    fixture.componentRef.setInput('trackId', 't1');
    component.addParameter.set('stereoWidth');
    component.addLane();
    const lane = automation.lanes()[0];
    component.addPointAt(lane, 0, component.laneHeight - 8);
    component.addPointAt(lane, component.barWidth(), 8);

    expect(lane.target.parameter).toBe('stereoWidth');
    expect(lane.points.map((point) => point.time)).toEqual([0, 2]);
    expect(lane.points.map((point) => point.value)).toEqual([-1, 1]);
    const view = component.laneViews()[0];
    expect(view.points[1].x).toBeCloseTo(component.barWidth(), 3);
  });

  it('keeps CC keyframes in transport steps for the voice sampler', () => {
    const lane = automation.ensureLane('t1', 'cc_1', { min: 0, max: 127 });
    component.addPointAt(lane, 50, component.laneHeight / 2);

    // CC lanes are recorded and sampled in steps, so x=50px stays step 8.
    expect(automation.lanes()[0].points[0].time).toBeCloseTo(8, 3);
  });

  it('clamps keyframes to the lane range and song length', () => {
    const lane = automation.ensureLane('t1', 'volume', { min: 0, max: 1 });
    component.addPointAt(lane, -40, -100); // before start / above range
    const point = automation.lanes()[0].points[0];
    expect(point.time).toBe(0);
    expect(point.value).toBe(1);
  });

  it('moves a keyframe, re-sorts the lane, and returns the new index', () => {
    const lane = automation.ensureLane('t1', 'volume', { min: 0, max: 1 });
    automation.addPoint(lane.id, 0, 0.2);
    automation.addPoint(lane.id, 4, 0.8);

    const newIndex = component.movePointTo(lane.id, 0, 6, 0.6);
    expect(newIndex).toBe(1);
    expect(automation.lanes()[0].points.map((p) => p.time)).toEqual([4, 6]);
    expect(automation.lanes()[0].points[1].value).toBeCloseTo(0.6, 3);
  });

  it('deletes keyframes and clears/removes lanes', () => {
    const lane = automation.ensureLane('t1', 'volume');
    automation.addPoint(lane.id, 0, 0.2);
    automation.addPoint(lane.id, 4, 0.4);

    component.deletePoint(lane.id, 0);
    expect(automation.lanes()[0].points.map((p) => p.time)).toEqual([4]);

    component.clearLane(automation.lanes()[0]);
    expect(automation.lanes()[0].points).toEqual([]);

    component.removeLane(automation.lanes()[0]);
    expect(automation.lanes()).toEqual([]);
  });

  it('renders a sampled curve path and positioned points', () => {
    const lane = automation.ensureLane('t1', 'volume', { min: 0, max: 1 });
    automation.addPoint(lane.id, 0, 0.25);
    automation.addPoint(lane.id, 2, 0.75);

    const view = component.laneViews()[0];
    expect(view.path.startsWith('M')).toBe(true);
    expect(view.path).toContain('L');
    expect(view.points).toHaveLength(2);
    expect(view.points[0].x).toBeCloseTo(0, 3);
    expect(view.points[1].x).toBeCloseTo(100, 3); // 2 s = 1 bar at 120 BPM
    expect(view.points[0].y).toBeGreaterThan(view.points[1].y); // higher value rises
  });

  it('maps steps through a mid-song meter change', () => {
    meterChanges = [
      { step: 0, span: 16 },
      { step: 32, span: 12 },
    ];
    // Bar 4 starts at step 44, so step 46 sits 2/12 into it.
    expect(component.timeToX(46)).toBeCloseTo((3 + 2 / 12) * 100, 6);
    expect(component.xToTime(component.timeToX(46))).toBeCloseTo(46, 6);
    // Four bars of this map end at step 56, not 64.
    expect(component.xToTime(400)).toBeCloseTo(56, 6);
  });

  it('round-trips geometry helpers for log-scaled filters', () => {
    expect(component.xToTime(component.timeToX(12))).toBeCloseTo(12, 6);
    const range = { min: 20, max: 20_000, logarithmic: true };
    for (const value of [20, 200, 2000, 20_000]) {
      expect(component.yToValue(component.valueToY(value, range), range)).toBeCloseTo(
        value,
        3,
      );
    }
  });

  it('emits the lane id for the full bezier editor', () => {
    const lane = automation.ensureLane('t1', 'volume');
    automation.addPoint(lane.id, 0, 0.5);
    fixture.detectChanges();

    const emitted: string[] = [];
    component.openBezierEditor.subscribe((id) => emitted.push(id));
    const curveButton = fixture.nativeElement.querySelector(
      '.automation-lane-action',
    ) as HTMLButtonElement;
    curveButton.click();
    expect(emitted).toEqual([lane.id]);
  });

  it('toggles lane enablement and interpolation', () => {
    const lane = automation.ensureLane('t1', 'volume');
    component.toggleLane(lane);
    expect(automation.lanes()[0].enabled).toBe(false);

    component.setInterpolation(
      automation.lanes()[0],
      { target: { value: 'bezier' } } as unknown as Event,
    );
    expect(automation.lanes()[0].interpolation).toBe('bezier');
  });
});
