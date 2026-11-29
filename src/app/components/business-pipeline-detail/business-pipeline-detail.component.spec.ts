import { TestBed, ComponentFixture } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { BusinessPipelineDetailComponent } from './business-pipeline-detail.component';
import { BusinessPipelineService } from '../../services/business-pipeline.service';
import { UserContextService } from '../../services/user-context.service';
import { InteractionDialogService } from '../../services/interaction-dialog.service';
import {
  UserProfileService,
  initialProfile,
} from '../../services/user-profile.service';
import type { UserProfile } from '../../types/profile.types';
import type { BusinessPipeline, BusinessStep } from '../../types/business.types';

/**
 * The pipeline timeline used to colour every stage up to `currentStageIndex`
 * as if it were finished, so an open first stage looked complete. Its impact
 * panel also quoted fixed "+12.4%" figures. These tests pin the timeline to the
 * stages' own status and the panel to counted evidence.
 */
describe('BusinessPipelineDetailComponent', () => {
  let fixture: ComponentFixture<BusinessPipelineDetailComponent>;
  let component: BusinessPipelineDetailComponent;
  let pipelines: ReturnType<typeof signal<BusinessPipeline[]>>;
  let profileSignal: WritableSignal<UserProfile>;

  const profile = (overrides: Partial<UserProfile> = {}): UserProfile =>
    JSON.parse(JSON.stringify({ ...initialProfile, ...overrides })) as UserProfile;

  const pipeline = (): BusinessPipeline => ({
    id: 'biz-1',
    type: 'Merch',
    name: 'Official Merch Pathway',
    status: 'Active',
    currentStageIndex: 1,
    stages: [
      { id: 's1', name: 'Stage One', status: 'Completed', steps: [] },
      { id: 's2', name: 'Stage Two', status: 'In Progress', steps: [] },
      { id: 's3', name: 'Stage Three', status: 'Locked', steps: [] },
    ],
    createdAt: 1,
    updatedAt: 1,
  });

  const circles = () =>
    Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.w-10.h-10')
    ) as HTMLElement[];

  const text = () => (fixture.nativeElement as HTMLElement).textContent || '';

  beforeEach(async () => {
    pipelines = signal<BusinessPipeline[]>([pipeline()]);
    profileSignal = signal(profile());
    await TestBed.configureTestingModule({
      imports: [BusinessPipelineDetailComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { params: of({ id: 'biz-1' }) } },
        {
          provide: BusinessPipelineService,
          useValue: {
            activePipelines: pipelines,
            updateStep: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: UserContextService, useValue: { setMainViewMode: jest.fn() } },
        {
          provide: InteractionDialogService,
          useValue: {
            alert: jest.fn().mockResolvedValue(undefined),
            prompt: jest.fn().mockResolvedValue(null),
          },
        },
        { provide: UserProfileService, useValue: { profile: profileSignal } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BusinessPipelineDetailComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('reads stage state from the stage status, not the active index', () => {
    const [completed, current, upcoming] = component.pipeline()!.stages;

    expect(component.stageState(completed)).toBe('complete');
    expect(component.stageState(current)).toBe('current');
    expect(component.stageState(upcoming)).toBe('upcoming');
  });

  it('draws one check for the finished stage and keeps the open stage numbered', () => {
    const [completed, current, upcoming] = circles();

    expect(completed.querySelector('.fa-check')).not.toBeNull();
    expect(completed.textContent?.trim()).toBe('');

    expect(current.querySelector('.fa-check')).toBeNull();
    expect(current.textContent?.trim()).toBe('2');

    expect(upcoming.querySelector('.fa-check')).toBeNull();
    expect(upcoming.textContent?.trim()).toBe('3');
  });

  it('shows every stage complete once the pipeline is completed', () => {
    const base = pipeline();
    pipelines.set([
      {
        ...base,
        status: 'Completed',
        currentStageIndex: 2,
        stages: base.stages.map((stage) => ({
          ...stage,
          status: 'Completed' as const,
        })),
      },
    ]);
    fixture.detectChanges();

    expect(circles().every((circle) => circle.querySelector('.fa-check'))).toBe(
      true
    );
    // The open-stage label no longer pulses "In Progress" on a finished run.
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.animate-pulse')
    ).toBeNull();
  });

  it('surfaces a failed step write instead of leaving a dead button', async () => {
    pipelines.set([
      {
        ...pipeline(),
        status: 'Active',
        currentStageIndex: 0,
        stages: [
          {
            id: 's1',
            name: 'Stage One',
            status: 'In Progress',
            steps: [
              {
                id: 'step-1',
                title: 'Split Sheets',
                description: '',
                status: 'Pending',
                aiGuidance: '',
              },
            ],
          },
        ],
      },
    ]);
    fixture.detectChanges();

    const service = TestBed.inject(BusinessPipelineService) as any;
    const dialog = TestBed.inject(InteractionDialogService) as any;
    service.updateStep.mockRejectedValueOnce(new Error('quota exceeded'));

    await component.completeStep(component.displayStage()!.steps[0]);

    expect(dialog.alert).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Step not saved' })
    );
  });

  it('explains a missing pathway instead of rendering a blank page', () => {
    pipelines.set([]);
    fixture.detectChanges();

    const nativeElement = fixture.nativeElement as HTMLElement;
    expect(nativeElement.querySelector('.pipeline-missing')).not.toBeNull();
    expect(nativeElement.textContent).toContain(
      'This pathway is not on your record'
    );
  });

  it('lets a finished phase be reviewed and its step reopened', async () => {
    const base = pipeline();
    pipelines.set([
      {
        ...base,
        stages: [
          {
            id: 's1',
            name: 'Stage One',
            status: 'Completed',
            steps: [
              {
                id: 'a',
                title: 'Moodboard',
                description: '',
                status: 'Completed',
                aiGuidance: '',
              },
            ],
          },
          base.stages[1],
          base.stages[2],
        ],
      },
    ]);
    fixture.detectChanges();

    // The open stage is phase two until the artist picks another one.
    expect(text()).toContain('Phase 2: Stage Two');

    component.selectStage(0);
    fixture.detectChanges();

    expect(text()).toContain('Phase 1: Stage One');
    expect(text()).toContain('Reviewing a finished phase');

    const reopen = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button')
    ).find((button) => button.textContent?.trim() === 'Reopen')!;
    reopen.click();
    await fixture.whenStable();

    const service = TestBed.inject(BusinessPipelineService) as unknown as {
      updateStep: jest.Mock;
    };
    expect(service.updateStep).toHaveBeenCalledWith(
      'biz-1',
      's1',
      'a',
      'Pending'
    );
  });

  it('keeps locked-stage steps read-only until their turn', async () => {
    const step = {
      id: 'later-step',
      title: 'Future paperwork',
      description: '',
      status: 'Pending' as const,
      aiGuidance: '',
      actionType: 'Template' as const,
    };
    const base = pipeline();
    pipelines.set([
      {
        ...base,
        currentStageIndex: 0,
        stages: [
          base.stages[0],
          base.stages[1],
          { ...base.stages[2], steps: [step] },
        ],
      },
    ]);
    fixture.detectChanges();
    component.selectStage(2);
    fixture.detectChanges();

    expect(text()).toContain('Reviewing an upcoming phase');
    expect(text()).toContain('This phase unlocks');
    const labels = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button')
    ).map((button) => button.textContent?.trim());
    expect(labels).not.toContain('Mark Complete');
    expect(labels).not.toContain('Run Template');

    // The template is not the only gate: direct calls must be refused too.
    component.completeStep(step);
    component.performAction(step);

    const service = TestBed.inject(BusinessPipelineService) as unknown as {
      updateStep: jest.Mock;
    };
    const dialog = TestBed.inject(InteractionDialogService) as unknown as {
      alert: jest.Mock;
    };
    expect(service.updateStep).not.toHaveBeenCalled();
    expect(dialog.alert).not.toHaveBeenCalled();
  });

  /** A pipeline whose open stage is a single "Design" step. */
  const designPipeline = (
    type: BusinessPipeline['type']
  ): BusinessPipeline => ({
    ...pipeline(),
    type,
    status: 'Active',
    currentStageIndex: 0,
    stages: [
      {
        id: 's1',
        name: 'Design Lab',
        status: 'In Progress',
        steps: [
          {
            id: 'step-design',
            title: 'Layout Generation',
            description: '',
            status: 'Pending',
            aiGuidance: '',
            actionType: 'Design',
          },
        ],
      },
    ],
  });

  it('opens the Merch Lab for a merchandise design step', () => {
    pipelines.set([designPipeline('Merch')]);
    fixture.detectChanges();

    component.performAction(component.displayStage()!.steps[0]);
    fixture.detectChanges();

    expect(component.activeModuleAction()).toBe('Design');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        'app-merch-design-lab'
      )
    ).not.toBeNull();
  });

  // No shipped plan attaches Design to a non-Merch pathway any more, but the
  // action type alone must never be enough to open a merchandise tool.
  it('refuses to open the Merch Lab for another module\u2019s design step', () => {
    pipelines.set([designPipeline('Website')]);
    fixture.detectChanges();
    const dialog = TestBed.inject(InteractionDialogService) as unknown as {
      alert: jest.Mock;
    };

    component.performAction(component.displayStage()!.steps[0]);
    fixture.detectChanges();

    // The Website layout step is not merchandise: the merch tool must stay shut.
    expect(component.activeModuleAction()).toBeNull();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        'app-merch-design-lab'
      )
    ).toBeNull();
    expect(dialog.alert).not.toHaveBeenCalled();
    expect(
      Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('button')
      ).map((button) => button.textContent?.trim())
    ).not.toContain('Run Design');
  });

  it('hides an action whose tool does not exist on a stored pathway', () => {
    // Pathways saved before this guard keep their old action types on the
    // record. "Run External" only ever announced that work was being prepared.
    pipelines.set([
      {
        ...designPipeline('Record Label'),
        stages: [
          {
            id: 's1',
            name: 'Legal Foundation',
            status: 'In Progress',
            steps: [
              {
                id: 'step-structure',
                title: 'Business Structure',
                description: '',
                status: 'Pending',
                aiGuidance: '',
                actionType: 'External' as unknown as BusinessStep['actionType'],
              },
            ],
          },
        ],
      },
    ]);
    fixture.detectChanges();
    const dialog = TestBed.inject(InteractionDialogService) as unknown as {
      alert: jest.Mock;
    };

    const labels = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button')
    ).map((button) => button.textContent?.trim());
    expect(labels).not.toContain('Run External');
    expect(labels).toContain('Mark Complete');

    // A direct call is refused too, so no dead action can run.
    component.performAction(component.displayStage()!.steps[0]);
    expect(component.activeModuleAction()).toBeNull();
    expect(dialog.alert).not.toHaveBeenCalled();
  });

  it('renames the pathway from its own header', async () => {
    const rename = jest.fn().mockResolvedValue(true);
    (TestBed.inject(BusinessPipelineService) as any).renamePipeline = rename;
    const dialog = TestBed.inject(InteractionDialogService) as any;
    dialog.prompt.mockResolvedValueOnce('Night Shift Records');

    await component.renamePipeline();

    expect(dialog.prompt).toHaveBeenCalledWith(
      expect.objectContaining({ initialValue: 'Official Merch Pathway' })
    );
    expect(rename).toHaveBeenCalledWith('biz-1', 'Night Shift Records');
  });

  it('quotes counted progress and evidence instead of invented percentages', () => {
    expect(text()).toContain('Evidence Impact');
    expect(text()).not.toContain('+12.4%');
    expect(text()).not.toContain('+8.0%');

    // One of this pipeline's three stages is complete.
    expect(component.pipelinePercent()).toBe(33);
    expect(text()).toContain('33%');
    expect(text()).toContain('1/3 stages');

    // Nothing is recorded on an empty profile, so no phase is scored.
    expect(
      component.spinePhases().every((phase) => phase.provenance === 'missing')
    ).toBe(true);
    expect(text()).toContain('No evidence');
    expect(
      component
        .spinePhases()
        .every((phase) => component.phasePercent(phase) === 0)
    ).toBe(true);
  });

  it('reflects evidence the artist records on the profile', () => {
    profileSignal.update(
      (current) =>
        ({
          ...current,
          legalInfrastructure: {
            ...(current as any).legalInfrastructure,
            isIncorporated: true,
          },
        }) as UserProfile
    );
    fixture.detectChanges();

    const business = component
      .spinePhases()
      .find((phase) => phase.id === 'business')!;

    expect(business.provenance).not.toBe('missing');
    expect(business.completed).toBeGreaterThan(0);
    expect(text()).toContain(
      `${business.completed}/${business.total} steps evidenced`
    );
    expect(component.phasePercent(business)).toBeGreaterThan(0);
  });
});
