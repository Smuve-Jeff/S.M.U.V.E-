import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BusinessPipelineService,
  pipelineProgress,
} from './business-pipeline.service';
import { LoggingService } from './logging.service';
import { UserProfileService, initialProfile } from './user-profile.service';
import type { UserProfile } from '../types/profile.types';
import {
  BUSINESS_PIPELINE_TYPES,
  type BusinessPipeline,
} from '../types/business.types';

describe('BusinessPipelineService', () => {
  let service: BusinessPipelineService;
  let profileSignal: WritableSignal<UserProfile>;
  let updateProfile: jest.Mock;

  const profile = (overrides: Partial<UserProfile> = {}): UserProfile =>
    JSON.parse(
      JSON.stringify({ ...initialProfile, ...overrides })
    ) as UserProfile;

  const completedPipeline: BusinessPipeline = {
    id: 'biz-old',
    type: 'PRO',
    name: 'Old PRO pathway',
    status: 'Completed',
    currentStageIndex: 1,
    stages: [
      { id: 'old-1', name: 'Affiliation', status: 'Completed', steps: [] },
      { id: 'old-2', name: 'Data Sync', status: 'Completed', steps: [] },
    ],
    createdAt: 1,
    updatedAt: 1,
  };

  const load = (value: UserProfile) => {
    profileSignal = signal(value);
    updateProfile = jest.fn().mockImplementation(async (next: UserProfile) => {
      profileSignal.set(next);
    });
    TestBed.configureTestingModule({
      providers: [
        BusinessPipelineService,
        {
          provide: UserProfileService,
          useValue: { profile: profileSignal, updateProfile },
        },
        {
          provide: LoggingService,
          useValue: {
            debug: jest.fn(),
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
          },
        },
      ],
    });
    service = TestBed.inject(BusinessPipelineService);
  };

  it('keeps a single open pipeline per module instead of stacking copies', async () => {
    load(profile());

    const first = await service.initializeModule(
      'Merch',
      'Official Merch Pathway'
    );
    const second = await service.initializeModule(
      'Merch',
      'Official Merch Pathway'
    );

    expect(second).toBe(first);
    expect(service.activePipelines()).toHaveLength(1);
    expect(updateProfile).toHaveBeenCalledTimes(1);
  });

  it('still allows a different module to be started', async () => {
    load(profile());

    await service.initializeModule('Merch', 'Official Merch Pathway');
    await service.initializeModule('Website', 'Official Website Pathway');

    expect(service.activePipelines().map((pipeline) => pipeline.type)).toEqual([
      'Merch',
      'Website',
    ]);
  });

  it('clears the previous record’s pathways when the next profile owns none', () => {
    load(profile({ businessPipelines: [completedPipeline] }));
    expect(service.activePipelines()).toHaveLength(1);

    // Signing into a fresh account installs a profile with no pathways. The
    // previous account's rows must not stay on screen under the new identity.
    profileSignal.set(profile());
    TestBed.flushEffects();

    expect(service.activePipelines()).toEqual([]);
  });

  it('starts a new pipeline once the previous one is completed', async () => {
    load(profile({ businessPipelines: [completedPipeline] } as any));

    const id = await service.initializeModule('PRO', 'Official PRO Pathway');

    expect(id).not.toBe(completedPipeline.id);
    expect(service.activePipelines().map((pipeline) => pipeline.status)).toEqual(
      ['Completed', 'Active']
    );
  });

  it('measures progress from completed stages, not the open stage', async () => {
    load(profile());
    const id = await service.initializeModule(
      'Merch',
      'Official Merch Pathway'
    );
    const current = () =>
      service.activePipelines().find((pipeline) => pipeline.id === id)!;

    // Stage one is open, but nothing is done yet.
    expect(current().currentStageIndex).toBe(0);
    expect(pipelineProgress(current())).toBe(0);

    await service.updateStep(id, 'stg-1', 'step-1', 'Completed');
    await service.updateStep(id, 'stg-1', 'step-2', 'Completed');

    expect(current().currentStageIndex).toBe(1);
    expect(pipelineProgress(current())).toBe(25);

    await service.updateStep(id, 'stg-2', 'step-3', 'Completed');
    expect(pipelineProgress(current())).toBe(50);

    // A phase only counts once every step in it is done.
    await service.updateStep(id, 'stg-3', 'step-4', 'Completed');
    expect(pipelineProgress(current())).toBe(50);
    await service.updateStep(id, 'stg-3', 'step-5', 'Completed');
    expect(pipelineProgress(current())).toBe(75);

    await service.updateStep(id, 'stg-4', 'step-6', 'Completed');
    await service.updateStep(id, 'stg-4', 'step-7', 'Completed');
    expect(current().status).toBe('Completed');
    expect(pipelineProgress(current())).toBe(100);
  });

  it('has no progress to report for a pipeline without stages', () => {
    expect(pipelineProgress({ ...completedPipeline, stages: [] })).toBe(0);
  });

  it('pulls the pipeline back to a stage whose step was reopened', async () => {
    load(profile());
    const id = await service.initializeModule(
      'Merch',
      'Official Merch Pathway'
    );
    const current = () =>
      service.activePipelines().find((pipeline) => pipeline.id === id)!;

    await service.updateStep(id, 'stg-1', 'step-1', 'Completed');
    await service.updateStep(id, 'stg-1', 'step-2', 'Completed');
    await service.updateStep(id, 'stg-2', 'step-3', 'Completed');
    expect(current().currentStageIndex).toBe(2);

    // Reopening an earlier step must not leave the open stage two phases ahead.
    await service.updateStep(id, 'stg-1', 'step-1', 'Pending');

    expect(current().currentStageIndex).toBe(0);
    expect(current().status).toBe('Active');
    expect(current().stages[0].status).toBe('In Progress');
  });

  it('removes an archived pathway without forcing a restore first', async () => {
    load(
      profile({
        businessPipelines: [{ ...completedPipeline, status: 'Archived' }],
      } as any)
    );

    expect(await service.removePipeline(completedPipeline.id)).toBe(true);
    expect(service.activePipelines()).toEqual([]);
  });

  it('builds a real stage plan for every pathway type', async () => {
    load(profile());

    for (const type of BUSINESS_PIPELINE_TYPES) {
      const id = await service.initializeModule(type, `Named ${type} pathway`);
      const pipeline = service
        .activePipelines()
        .find((candidate) => candidate.id === id)!;

      // An empty plan would sit at a permanent 0% with nothing to act on.
      expect(pipeline.stages.length).toBeGreaterThan(0);
      expect(pipeline.stages.every((stage) => stage.steps.length > 0)).toBe(
        true
      );
    }
  });

  it('runs every pathway from a first stage to a real finish', async () => {
    load(profile());

    for (const type of BUSINESS_PIPELINE_TYPES) {
      const id = await service.initializeModule(type, `Named ${type} pathway`);
      const pipeline = service
        .activePipelines()
        .find((candidate) => candidate.id === id)!;
      const stages = pipeline.stages;

      // A plan that stops after its first phase never reaches a launch, a
      // payout, or a review — those modules were only a stub.
      expect(stages.length).toBeGreaterThanOrEqual(3);
      expect(stages.flatMap((stage) => stage.steps).length).toBeGreaterThanOrEqual(
        5
      );
      expect(stages[0].status).toBe('In Progress');
      expect(stages.slice(1).every((stage) => stage.status === 'Locked')).toBe(
        true
      );

      // Step ids address a write; a duplicate would update the wrong step.
      const ids = stages.flatMap((stage) =>
        stage.steps.map((step) => step.id)
      );
      expect(new Set(ids).size).toBe(ids.length);

      // The last phase has real work, not a placeholder step.
      expect(stages[stages.length - 1].steps.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('offers an attached tool only where that module has one', async () => {
    load(profile());

    const stepsFor = async (type: (typeof BUSINESS_PIPELINE_TYPES)[number]) => {
      const id = await service.initializeModule(type, `Named ${type} pathway`);
      return service
        .activePipelines()
        .find((candidate) => candidate.id === id)!
        .stages.flatMap((stage) => stage.steps);
    };

    // The Merch Lab is the only design tool, and only merch work uses it.
    const merch = await stepsFor('Merch');
    expect(merch.find((step) => step.title === 'AI Mockups')?.actionType).toBe(
      'Design'
    );

    // The Website plan has no site builder, so its layout step must not render
    // a "Run Design" button that only explains it cannot run.
    const website = await stepsFor('Website');
    const layout = website.find((step) => step.title === 'Layout Generation')!;
    expect(layout.actionType).toBeUndefined();
    expect(website.some((step) => step.actionType === 'Design')).toBe(false);

    // No plan may attach an action this app cannot open. The pathway page only
    // runs the Merch Lab and the legal suite; "External", "Form" and "Upload"
    // buttons used to open a note that the work was being prepared.
    for (const type of BUSINESS_PIPELINE_TYPES) {
      for (const step of await stepsFor(type)) {
        if (!step.actionType) continue;
        expect(['Design', 'Template']).toContain(step.actionType);
        if (step.actionType === 'Design') expect(type).toBe('Merch');
      }
    }

    // Filing an LLC happens at the registry, so the step carries no action.
    const label = await stepsFor('Record Label');
    expect(
      label.find((step) => step.title === 'Business Structure')?.actionType
    ).toBeUndefined();
  });

  it('gives two pathways created in the same millisecond different ids', async () => {
    load(profile());
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);

    try {
      const first = await service.initializeModule('Merch', 'Merch A');
      const second = await service.initializeModule('Website', 'Site B');

      // A shared id makes the detail route resolve to the wrong pathway.
      expect(first).not.toBe(second);
      expect(service.activePipelines()).toHaveLength(2);
    } finally {
      now.mockRestore();
    }
  });

  it('renames a pathway and keeps the new name on the profile', async () => {
    load(profile());
    const id = await service.initializeModule(
      'Record Label',
      'Official Record Label Pathway'
    );

    expect(await service.renamePipeline(id, '  Night Shift Records  ')).toBe(
      true
    );

    // The entity's real name is what belongs on the record.
    expect(service.activePipelines()[0].name).toBe('Night Shift Records');
    expect((profileSignal() as any).businessPipelines[0].name).toBe(
      'Night Shift Records'
    );
  });

  it('refuses to rename a pathway to nothing', async () => {
    load(profile());
    const id = await service.initializeModule(
      'Record Label',
      'Official Record Label Pathway'
    );

    expect(await service.renamePipeline(id, '   ')).toBe(false);
    expect(service.activePipelines()[0].name).toBe(
      'Official Record Label Pathway'
    );
  });

  it('removes a completed pipeline from the profile', async () => {
    load(profile({ businessPipelines: [completedPipeline] } as any));
    expect(service.activePipelines()).toHaveLength(1);

    const removed = await service.removePipeline(completedPipeline.id);

    expect(removed).toBe(true);
    expect(service.activePipelines()).toEqual([]);
    expect((profileSignal() as any).businessPipelines).toEqual([]);
  });

  it('refuses to remove a pipeline that is still open', async () => {
    load(profile());
    const id = await service.initializeModule(
      'Merch',
      'Official Merch Pathway'
    );

    const removed = await service.removePipeline(id);

    expect(removed).toBe(false);
    expect(service.activePipelines().map((pipeline) => pipeline.id)).toEqual([
      id,
    ]);
    expect(updateProfile).toHaveBeenCalledTimes(1);
  });

  it('archives a completed pipeline without losing it, and restores it', async () => {
    load(profile({ businessPipelines: [completedPipeline] } as any));

    expect(await service.archivePipeline(completedPipeline.id)).toBe(true);
    expect(service.activePipelines()[0].status).toBe('Archived');
    expect((profileSignal() as any).businessPipelines[0].status).toBe(
      'Archived'
    );

    expect(await service.restorePipeline(completedPipeline.id)).toBe(true);
    expect(service.activePipelines()[0].status).toBe('Completed');
  });

  it('refuses to archive a pipeline that is still open', async () => {
    load(profile());
    const id = await service.initializeModule(
      'Merch',
      'Official Merch Pathway'
    );

    expect(await service.archivePipeline(id)).toBe(false);
    expect(service.activePipelines()[0].status).toBe('Active');
  });

  it('starts a fresh pipeline when the previous one is archived', async () => {
    load(
      profile({
        businessPipelines: [{ ...completedPipeline, status: 'Archived' }],
      } as any)
    );

    const id = await service.initializeModule('PRO', 'Official PRO Pathway');

    expect(id).not.toBe(completedPipeline.id);
    expect(service.activePipelines().map((pipeline) => pipeline.status)).toEqual(
      ['Archived', 'Active']
    );
  });
});
