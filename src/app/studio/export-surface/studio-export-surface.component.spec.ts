import { ComponentFixture, TestBed } from "@angular/core/testing";
import { signal } from "@angular/core";

import { StudioExportSurfaceComponent } from "./studio-export-surface.component";
import { ExportService } from "../../services/export.service";
import { ProjectWorkspaceService } from "../project-workspace.service";
import { ExportReviewService } from "./export-review.service";
import { ReleasePipelineService } from "../../services/release-pipeline.service";
import { CollaborationService } from "../../services/collaboration.service";
import { MusicManagerService } from "../../services/music-manager.service";
import { makeWavBlob } from "../../testing/mocks/wav-fixture";

describe("StudioExportSurfaceComponent", () => {
  let fixture: ComponentFixture<StudioExportSurfaceComponent>;
  let component: StudioExportSurfaceComponent;

  const metadata = signal<{ id?: string; name: string } | null>({
    id: "proj-demo",
    name: "Demo Set",
  });
  const projectWorkspace = {
    metadata,
    downloadProjectBundle: jest.fn(),
  };

  const releasePipeline = {
    activeRelease: signal<any>(null),
    fileMasterDelivery: jest.fn(),
  };

  const conflicts = signal<any[]>([]);
  const collaboration = {
    pendingConflicts: conflicts,
    resolveConflict: jest.fn((trackId: string, fieldKey: string) => {
      conflicts.update((list) =>
        list.filter(
          (conflict) =>
            !(conflict.trackId === trackId && conflict.fieldKey === fieldKey),
        ),
      );
    }),
  };

  const musicManager = {
    tracks: signal([{ id: "track-1", name: "Lead Vocal" }]),
  };

  const wavBlob = () => new Blob(["wav"], { type: "audio/wav" });

  const exportService = {
    renderProjectOffline: jest.fn(),
    masterRetainedMix: jest.fn(),
    applySmuvePolish: jest.fn(),
    exportToFormat: jest.fn(),
    downloadBlob: jest.fn(),
    exportProjectMidi: jest.fn(),
    exportStems: jest.fn(),
    exportAndShare: jest.fn(),
    shareBlob: jest.fn(),
    analyzeBuffer: jest.fn(),
    audioBufferToWav: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
  };

  const readBlobText = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blob);
    });

  const readBlobBytes = (blob: Blob): Promise<Uint8Array> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    metadata.set({ id: "proj-demo", name: "Demo Set" });
    releasePipeline.activeRelease.set(null);
    releasePipeline.fileMasterDelivery.mockReset();
    conflicts.set([]);
    collaboration.resolveConflict.mockClear();
    exportService.renderProjectOffline.mockResolvedValue({});
    exportService.masterRetainedMix.mockResolvedValue({});
    exportService.applySmuvePolish.mockResolvedValue({});
    exportService.exportToFormat.mockResolvedValue(wavBlob());
    exportService.exportProjectMidi.mockReturnValue(wavBlob());
    exportService.exportStems.mockResolvedValue(wavBlob());
    exportService.exportAndShare.mockResolvedValue(true);
    exportService.shareBlob.mockResolvedValue(true);
    exportService.analyzeBuffer.mockReturnValue({
      peakDb: -1.4,
      truePeakDb: -1.2,
      lufs: -11.5,
      lra: 7.8,
      correlation: 0.62,
    });

    TestBed.configureTestingModule({
      imports: [StudioExportSurfaceComponent],
      providers: [
        { provide: ExportService, useValue: exportService },
        { provide: ProjectWorkspaceService, useValue: projectWorkspace },
        { provide: ReleasePipelineService, useValue: releasePipeline },
        { provide: CollaborationService, useValue: collaboration },
        { provide: MusicManagerService, useValue: musicManager },
        ExportReviewService,
      ],
    });

    fixture = TestBed.createComponent(StudioExportSurfaceComponent);
    fixture.detectChanges();
    component = fixture.componentInstance;
  });

  describe("delivery presets", () => {
    it("saves the current format, rate and depth and reapplies them", () => {
      component.setFormat({ target: { value: "mp3" } } as unknown as Event);
      component.setSampleRate({
        target: { value: "48000" },
      } as unknown as Event);
      component.setStemBitDepth({
        target: { value: "16" },
      } as unknown as Event);
      component.setBitrate({
        target: { value: "256000" },
      } as unknown as Event);
      component.setPresetName("Video deliverable");
      component.savePreset();

      expect(component.presets()).toHaveLength(1);
      const preset = component.presets()[0];
      expect(preset).toMatchObject({
        name: "Video deliverable",
        format: "mp3",
        sampleRate: 48000,
        stemBitDepth: 16,
        bitrate: 256000,
      });
      // Persisted, so a reload keeps the delivery setup.
      expect(localStorage.getItem("smuve_export_presets_v1")).toContain(
        "Video deliverable",
      );

      // Change the live options, then apply the preset back.
      component.setFormat({ target: { value: "wav24" } } as unknown as Event);
      component.setSampleRate({
        target: { value: "44100" },
      } as unknown as Event);
      component.setStemBitDepth({
        target: { value: "24" },
      } as unknown as Event);
      component.applyPreset(preset);

      expect(component.format()).toBe("mp3");
      expect(component.sampleRate()).toBe(48000);
      expect(component.stemBitDepth()).toBe(16);
      expect(component.bitrate()).toBe(256000);
    });

    it("overwrites a preset with the same name instead of duplicating", () => {
      component.setPresetName("Release");
      component.savePreset();
      component.setFormat({ target: { value: "flac" } } as unknown as Event);
      component.setPresetName("Release");
      component.savePreset();

      expect(component.presets()).toHaveLength(1);
      expect(component.presets()[0].format).toBe("flac");
    });

    it("deletes a saved preset", () => {
      component.setPresetName("Temporary");
      component.savePreset();
      const id = component.presets()[0].id;
      component.deletePreset(id);
      expect(component.presets()).toHaveLength(0);
      expect(localStorage.getItem("smuve_export_presets_v1")).toBe("[]");
    });
  });

  describe("options", () => {
    it("states that exports are included without a subscription", () => {
      const note = fixture.nativeElement.querySelector(".export-free-note");
      expect(note).not.toBeNull();
      expect(note.textContent).toContain("Included with Studio");
      expect(note.textContent).toContain("without a subscription");
    });

    it("defaults to 24-bit WAV at 44.1 kHz", () => {
      expect(component.formatLabel()).toBe("WAV 24-bit");
      expect(component.sampleRate()).toBe(44100);
      expect(component.stemBitDepth()).toBe(24);
    });

    it("tracks the chosen format, rate and stem depth", () => {
      component.setFormat({ target: { value: "mp3" } } as unknown as Event);
      component.setSampleRate({
        target: { value: "48000" },
      } as unknown as Event);
      component.setStemBitDepth({
        target: { value: "16" },
      } as unknown as Event);

      expect(component.formatLabel()).toBe("MP3 192k");
      expect(component.sampleRate()).toBe(48000);
      expect(component.stemBitDepth()).toBe(16);
    });

    it("falls back to 44.1 kHz for an unknown rate", () => {
      component.setSampleRate({
        target: { value: "nope" },
      } as unknown as Event);
      expect(component.sampleRate()).toBe(44100);
    });

    it("shows and applies the lossy-codec bitrate", async () => {
      component.setFormat({ target: { value: "mp3" } } as unknown as Event);
      expect(component.supportsBitrate()).toBe(true);
      expect(component.bitrate()).toBe(192000);
      expect(component.formatLabel()).toBe("MP3 192k");

      component.setBitrate({
        target: { value: "320000" },
      } as unknown as Event);
      expect(component.formatLabel()).toBe("MP3 320k");

      await component.exportMixdown();
      await component.confirmExport();
      expect(exportService.exportToFormat).toHaveBeenCalledWith(
        {},
        "mp3",
        320000,
      );

      component.setFormat({ target: { value: "m4a" } } as unknown as Event);
      component.setBitrate({
        target: { value: "256000" },
      } as unknown as Event);
      component.setSampleRate({
        target: { value: "48000" },
      } as unknown as Event);
      await component.shareExport();
      expect(exportService.exportAndShare).toHaveBeenCalledWith("m4a", {
        bitrate: 256000,
        sampleRate: 48000,
      });
    });
  });

  describe("exportMixdown", () => {
    it("renders and measures the chosen rate before asking for a decision", async () => {
      component.setSampleRate({
        target: { value: "48000" },
      } as unknown as Event);

      await component.exportMixdown();

      expect(exportService.renderProjectOffline).toHaveBeenCalledWith(
        expect.objectContaining({
          sampleRate: 48000,
          preMaster: true,
          onProgress: expect.any(Function),
        }),
      );
      expect(exportService.masterRetainedMix).toHaveBeenCalledTimes(1);
      expect(exportService.applySmuvePolish).toHaveBeenCalled();
      expect(exportService.analyzeBuffer).toHaveBeenCalled();
      // Nothing left the browser yet.
      expect(exportService.exportToFormat).not.toHaveBeenCalled();
      expect(exportService.downloadBlob).not.toHaveBeenCalled();
      expect(component.pendingExport()).toMatchObject({
        format: "wav24",
        sampleRate: 48000,
      });
      expect(component.busy()).toBe(false);
      expect(component.feedback()).toBeNull();
    });

    it("masters and encodes the retained mix only after confirmation", async () => {
      await component.exportMixdown();
      const measured = component.analysis();

      await component.confirmExport();

      expect(exportService.exportToFormat).toHaveBeenCalledWith({}, "wav24");
      // One master pass to review, a second against the chain at delivery.
      expect(exportService.masterRetainedMix).toHaveBeenCalledTimes(2);
      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/^Demo_Set_\d+\.wav$/),
      );
      expect(component.pendingExport()).toBeNull();
      // Re-mastered at delivery, so the numbers are equal, not the same object.
      expect(component.analysis()).toEqual(measured);
      expect(component.feedback()?.tone).toBe("ok");
    });

    it("files the delivered master into the release pipeline as evidence", async () => {
      await component.exportMixdown();
      await component.confirmExport();

      const receipt = component.deliveryReceipt();
      expect(receipt).not.toBeNull();
      expect(receipt?.comparison.targetId).toBe("spotify");

      releasePipeline.fileMasterDelivery.mockResolvedValue({
        releaseName: "Demo Set",
        trackTitle: "Demo Set",
        releaseCreated: true,
        trackCreated: true,
      });

      await component.fileDeliveryForRelease();

      expect(releasePipeline.fileMasterDelivery).toHaveBeenCalledWith(
        "proj-demo",
        "Demo Set",
        expect.objectContaining({
          method: "download",
          targetId: "spotify",
          lufs: -11.5,
          truePeakDb: -1.2,
          correlation: 0.62,
          // The numbers are a measured miss against -14 +/-1; filing must not
          // turn that into a pass.
          allPass: false,
        }),
      );
      expect(component.releaseFiling()).toMatchObject({
        releaseName: "Demo Set",
        trackTitle: "Demo Set",
      });
      expect(component.feedback()?.text).toContain("Started");
    });

    it("does not file a delivered master while a collaborator edit is unresolved", async () => {
      await component.exportMixdown();
      await component.confirmExport();
      expect(component.deliveryReceipt()).not.toBeNull();

      conflicts.set([
        {
          trackId: "track-1",
          fieldKey: "volume",
          localValue: 0.8,
          remoteValue: 0.5,
          remoteUserId: "user-2",
          remoteUserName: "Nova",
          remoteAtMs: 1,
        },
      ]);
      releasePipeline.fileMasterDelivery.mockResolvedValue({
        releaseName: "Demo Set",
        trackTitle: "Demo Set",
        releaseCreated: true,
        trackCreated: true,
      });

      await component.fileDeliveryForRelease();

      expect(releasePipeline.fileMasterDelivery).not.toHaveBeenCalled();
      expect(component.releaseFiling()).toBeNull();
      expect(component.deliveryReceipt()).not.toBeNull();
      expect(component.feedback()?.text).toContain(
        "before filing this master",
      );
    });

    it("blocks delivery while a collaborator edit is unresolved", async () => {
      conflicts.set([
        {
          trackId: "track-1",
          fieldKey: "volume",
          localValue: 0.8,
          remoteValue: 0.5,
          remoteUserId: "user-2",
          remoteUserName: "Nova",
          remoteAtMs: 1,
        },
      ]);
      await component.exportMixdown();

      await component.confirmExport();

      expect(exportService.downloadBlob).not.toHaveBeenCalled();
      expect(component.pendingExport()).not.toBeNull();
      expect(component.feedback()?.text).toContain(
        "Resolve 1 unresolved collaborator edit before exporting this master",
      );

      component.resolveCollaborationConflict(conflicts()[0], "mine");
      expect(conflicts()).toHaveLength(0);
      expect(component.pendingExport()).not.toBeNull();

      await component.confirmExport();
      expect(exportService.downloadBlob).toHaveBeenCalled();
    });

    it("invalidates a measured review when the collaborator's value is applied", async () => {
      await component.exportMixdown();
      conflicts.set([
        {
          trackId: "track-1",
          fieldKey: "volume",
          localValue: 0.8,
          remoteValue: 0.5,
          remoteUserId: "user-2",
          remoteUserName: "Nova",
          remoteAtMs: 1,
        },
      ]);

      component.resolveCollaborationConflict(conflicts()[0], "theirs");

      expect(conflicts()).toHaveLength(0);
      expect(component.pendingExport()).toBeNull();
      expect(component.analysis()).toBeNull();
      expect(component.feedback()?.text).toContain(
        "render a fresh mixdown before exporting",
      );
    });

    it("renders the conflicting values and the two resolution choices", async () => {
      conflicts.set([
        {
          trackId: "track-1",
          fieldKey: "volume",
          localValue: 0.8,
          remoteValue: 0.5,
          remoteUserId: "user-2",
          remoteUserName: "Nova",
          remoteAtMs: 1,
        },
      ]);
      await component.exportMixdown();
      fixture.detectChanges();

      const text = fixture.nativeElement.textContent;
      expect(text).toContain("Lead Vocal · volume");
      expect(text).toContain("Yours");
      expect(text).toContain("0.8");
      expect(text).toContain("Nova");
      expect(text).toContain("0.5");
      expect(text).toContain("Keep mine");
      expect(text).toContain("Use theirs");
    });

    it("does not start a second render while a decision is pending", async () => {
      await component.exportMixdown();

      await component.exportMixdown();

      expect(exportService.renderProjectOffline).toHaveBeenCalledTimes(1);
    });

    it("opens Mastering without downloading or discarding the review", async () => {
      await component.exportMixdown();
      component.deliveryTargetId.set("cd");
      const emit = jest.spyOn(component.openMastering, "emit");

      component.openMasteringFromReview();

      expect(emit).toHaveBeenCalledWith("cd");
      expect(component.pendingExport()).not.toBeNull();
      expect(component.analysis()).not.toBeNull();
      expect(component.reviewNeedsRefresh()).toBe(true);
      expect(exportService.downloadBlob).not.toHaveBeenCalled();
    });

    it("restores the measured render when the Export view is recreated", async () => {
      await component.exportMixdown();
      const measured = component.analysis();
      const format = component.format();

      const revived = TestBed.createComponent(
        StudioExportSurfaceComponent,
      ).componentInstance;

      expect(revived.pendingExport()).not.toBeNull();
      expect(revived.analysis()).toEqual(measured);
      expect(revived.format()).toBe(format);
      expect(revived.status()).toContain("Master measured");
      // Restoring must not turn the measured master into a download.
      expect(exportService.downloadBlob).not.toHaveBeenCalled();
    });

    it("does not restore a render made for a different project", async () => {
      await component.exportMixdown();
      metadata.set({ name: "Another Set" });

      const revived = TestBed.createComponent(
        StudioExportSurfaceComponent,
      ).componentInstance;

      expect(revived.pendingExport()).toBeNull();
      expect(revived.analysis()).toBeNull();
    });

    it("refreshes a stale review by re-mastering the retained mix", async () => {
      await component.exportMixdown();
      component.openMasteringFromReview();

      await component.refreshPendingExport();

      // The arrangement is rendered once; only the master pass repeats.
      expect(exportService.renderProjectOffline).toHaveBeenCalledTimes(1);
      expect(exportService.masterRetainedMix).toHaveBeenCalledTimes(2);
      expect(component.pendingExport()).not.toBeNull();
      expect(component.reviewNeedsRefresh()).toBe(false);
      expect(exportService.analyzeBuffer).toHaveBeenCalledTimes(2);
    });

    it("applies the current master at download without re-rendering", async () => {
      await component.exportMixdown();
      component.openMasteringFromReview();

      await component.confirmExport();

      expect(exportService.renderProjectOffline).toHaveBeenCalledTimes(1);
      expect(exportService.masterRetainedMix).toHaveBeenCalledTimes(2);
      expect(exportService.exportToFormat).toHaveBeenCalledWith({}, "wav24");
      expect(exportService.downloadBlob).toHaveBeenCalled();
    });

    it("clears the stored review when it is discarded", async () => {
      await component.exportMixdown();

      component.discardPendingExport();
      const revived = TestBed.createComponent(
        StudioExportSurfaceComponent,
      ).componentInstance;

      expect(revived.pendingExport()).toBeNull();
    });

    it("keeps Share Mixdown available while a review is pending", async () => {
      await component.exportMixdown();
      fixture.detectChanges();

      const share = Array.from(
        fixture.nativeElement.querySelectorAll("button"),
      ).find((button: HTMLButtonElement) =>
        button.textContent?.includes("Share Mixdown"),
      ) as HTMLButtonElement;

      expect(share).toBeTruthy();
      expect(share.disabled).toBe(false);
    });

    it("shares from the review action row", async () => {
      await component.exportMixdown();
      fixture.detectChanges();

      const actions = fixture.nativeElement.querySelector(
        ".export-analysis-actions",
      ) as HTMLElement;
      const share = Array.from(actions.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === "Share",
      ) as HTMLButtonElement;

      expect(share).toBeTruthy();
      share.click();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(exportService.shareBlob).toHaveBeenCalled();
    });

    it("shares the reviewed master without rendering the arrangement again", async () => {
      await component.exportMixdown();
      const renders = exportService.renderProjectOffline.mock.calls.length;

      await component.shareExport();

      expect(exportService.renderProjectOffline).toHaveBeenCalledTimes(renders);
      expect(exportService.masterRetainedMix).toHaveBeenCalledTimes(2);
      expect(exportService.exportToFormat).toHaveBeenCalledWith({}, "wav24");
      expect(exportService.shareBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/^Demo_Set_\d+\.wav$/),
      );
      expect(exportService.exportAndShare).not.toHaveBeenCalled();
      // The review survives an ambiguous share result, so it can be retried.
      expect(component.pendingExport()).not.toBeNull();
      expect(component.analysis()).not.toBeNull();
      expect(component.feedback()?.tone).toBe("ok");
    });

    it("discards the pending render without exporting", async () => {
      await component.exportMixdown();

      component.discardPendingExport();

      expect(component.pendingExport()).toBeNull();
      expect(component.analysis()).toBeNull();
      expect(exportService.exportToFormat).not.toHaveBeenCalled();
      expect(exportService.downloadBlob).not.toHaveBeenCalled();
    });

    it("reports the measured stats of the encoded mix", async () => {
      exportService.analyzeBuffer.mockReturnValue({
        peakDb: 0.1,
        truePeakDb: 0.4,
        lufs: -7.2,
        lra: 5.1,
        correlation: 0.2,
      });

      await component.exportMixdown();

      const measured = component.analysis();
      expect(exportService.analyzeBuffer).toHaveBeenCalled();
      expect(measured).toMatchObject({ lufs: -7.2, truePeakDb: 0.4 });
      expect(measured?.warnings).toHaveLength(2);
      expect(measured?.warnings.join(' ')).toContain('dBTP');
    });

    it("keeps the export valid when analysis itself fails", async () => {
      exportService.analyzeBuffer.mockImplementation(() => {
        throw new Error("unreadable buffer");
      });

      await component.exportMixdown();
      expect(component.analysis()).toBeNull();
      expect(component.pendingExport()).not.toBeNull();

      await component.confirmExport();

      expect(component.feedback()?.tone).toBe("ok");
      expect(exportService.downloadBlob).toHaveBeenCalled();
    });

    it("feeds real render progress into the export meter", async () => {
      let report: ((percent: number) => void) | undefined;
      exportService.renderProjectOffline.mockImplementation(
        async (options: any) => {
          report = options.onProgress;
          return {};
        },
      );

      const pending = component.exportMixdown();
      expect(report).toBeDefined();
      report!(37);

      expect(component.progress()).toBe(37);
      expect(component.status()).toBe("Rendering mixdown… 37%");
      await pending;
    });

    it("cancels a mixdown between render stages", async () => {
      let signal: AbortSignal | undefined;
      exportService.renderProjectOffline.mockImplementation(
        (options: any) =>
          new Promise((_resolve, reject) => {
            signal = options.signal;
            signal!.addEventListener("abort", () =>
              reject(new DOMException("Export cancelled.", "AbortError")),
            );
          }),
      );

      const pending = component.exportMixdown();
      expect(component.busy()).toBe(true);
      expect(component.canCancel()).toBe(true);
      component.cancelExport();
      expect(signal?.aborted).toBe(true);

      await pending;
      expect(component.busy()).toBe(false);
      expect(component.feedback()).toEqual({
        tone: "ok",
        text: "Export cancelled",
      });
    });

    it("names the file after the bytes when a codec falls back to WAV", async () => {
      component.setFormat({ target: { value: "mp3" } } as unknown as Event);

      await component.exportMixdown();
      await component.confirmExport();

      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/\.wav$/),
      );
    });

    it("surfaces the render error and clears the busy state", async () => {
      exportService.renderProjectOffline.mockRejectedValue(
        new Error("Offline export supports up to 10 minutes"),
      );

      await component.exportMixdown();

      expect(component.busy()).toBe(false);
      expect(component.feedback()).toEqual({
        tone: "error",
        text: "Mixdown export failed · Offline export supports up to 10 minutes",
      });
    });
  });

  describe("delivery target", () => {
    it("defaults to streaming and has no comparison before a render", () => {
      expect(component.deliveryTargetId()).toBe("spotify");
      expect(component.deliveryComparison()).toBeNull();
    });

    it("compares the measured master and remembers the chosen target", async () => {
      exportService.analyzeBuffer.mockReturnValue({
        peakDb: -1.8,
        truePeakDb: -1.4,
        lufs: -14.2,
        lra: 6.4,
        correlation: 0.3,
      });

      await component.exportMixdown();

      expect(component.deliveryComparison()?.allPass).toBe(true);
      expect(component.deliveryComparison()?.checks).toHaveLength(3);

      component.setDeliveryTarget({
        target: { value: "cd" },
      } as unknown as Event);

      expect(component.deliveryTargetId()).toBe("cd");
      expect(component.deliveryComparison()?.targetId).toBe("cd");
      expect(component.deliveryComparison()?.allPass).toBe(false);
      expect(localStorage.getItem("smuve_export_target_v1")).toBe("cd");
    });

    it("ignores an unknown target id", () => {
      component.setDeliveryTarget({
        target: { value: "not-a-target" },
      } as unknown as Event);

      expect(component.deliveryTargetId()).toBe("spotify");
    });
  });

  describe("exportStems", () => {
    it("reports real file progress and passes the chosen render options", async () => {
      let report: ((completed: number, total: number) => void) | undefined;
      let resolveZip: ((blob: Blob) => void) | undefined;

      exportService.exportStems.mockImplementation((options: any) => {
        report = options.onProgress;
        return new Promise<Blob>((resolve) => {
          resolveZip = resolve;
        });
      });

      const pending = component.exportStems();

      expect(component.busy()).toBe(true);
      expect(exportService.exportStems).toHaveBeenCalledWith(
        expect.objectContaining({ bitDepth: 24, sampleRate: 44100 }),
      );

      report?.(1, 4);
      expect(component.progress()).toBe(25);

      report?.(3, 4);
      expect(component.progress()).toBe(75);

      resolveZip?.(wavBlob());
      await pending;

      expect(component.busy()).toBe(false);
      expect(component.progress()).toBeNull();
      expect(component.feedback()?.tone).toBe("ok");
    });

    it("ignores a second run while one is in flight", async () => {
      exportService.exportStems.mockImplementation(
        () => new Promise<Blob>(() => undefined),
      );

      void component.exportStems();
      await component.exportStems();

      expect(exportService.exportStems).toHaveBeenCalledTimes(1);
    });

    it("surfaces a stem failure", async () => {
      exportService.exportStems.mockRejectedValue(new Error("disk full"));

      await component.exportStems();

      expect(component.busy()).toBe(false);
      expect(component.feedback()).toEqual({
        tone: "error",
        text: "Stem export failed · disk full",
      });
    });
  });

  describe("export job sheet", () => {
    it("tracks mixdown render and export, then shares the finished file", async () => {
      await component.exportMixdown();
      expect(component.exportJobs()[0]).toEqual(
        expect.objectContaining({
          label: "Mixdown render",
          status: "done",
        }),
      );

      await component.confirmExport();
      const job = component.exportJobs()[0];
      expect(job).toEqual(
        expect.objectContaining({
          label: "Mixdown export",
          status: "done",
          canShare: true,
        }),
      );
      expect(job.blob).toBeInstanceOf(Blob);
      expect(job.fileName).toMatch(/\.wav$/);

      await component.shareJob(job);

      expect(exportService.shareBlob).toHaveBeenCalledWith(
        job.blob,
        job.fileName,
      );
      expect(component.feedback()?.text).toContain("Share sheet opened");
    });

    it("marks a cancelled render in the job sheet", async () => {
      exportService.renderProjectOffline.mockImplementation(
        (options: any) => {
          options.onProgress?.(37);
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () =>
              reject(new DOMException("Export cancelled.", "AbortError")),
            );
          });
        },
      );

      const pending = component.exportMixdown();
      component.cancelExport();
      await pending;

      expect(component.exportJobs()[0]).toEqual(
        expect.objectContaining({ status: "cancelled", progress: 37 }),
      );
    });

    it("keeps a finished stem job shareable", async () => {
      await component.exportStems();

      const job = component.exportJobs()[0];
      expect(job).toEqual(
        expect.objectContaining({
          label: "Stems",
          status: "done",
          canShare: true,
          fileName: "Demo_Set_stems.zip",
        }),
      );
      expect(job.blob).toBeInstanceOf(Blob);
    });
  });

  describe("project, MIDI and share", () => {
    it("downloads the project bundle", () => {
      component.exportProject();

      expect(projectWorkspace.downloadProjectBundle).toHaveBeenCalled();
      expect(component.feedback()?.tone).toBe("ok");
    });

    it("reports a failing bundle export", () => {
      projectWorkspace.downloadProjectBundle.mockImplementationOnce(() => {
        throw new Error("storage offline");
      });

      component.exportProject();

      expect(component.feedback()).toEqual({
        tone: "error",
        text: "Project export failed · storage offline",
      });
    });

    it("exports the arrangement as a MIDI file named after the project", () => {
      component.exportMidi();

      expect(exportService.exportProjectMidi).toHaveBeenCalled();
      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/^Demo_Set_\d+\.mid$/),
      );
    });

    it("shares the mixdown in the selected format", async () => {
      component.setFormat({ target: { value: "m4a" } } as unknown as Event);

      await component.shareExport();

      expect(exportService.exportAndShare).toHaveBeenCalledWith("m4a", {
        bitrate: 128000,
        sampleRate: 44100,
      });
      expect(component.feedback()).toEqual({
        tone: "ok",
        text: "Share sheet opened with the mixdown",
      });
    });

    it("reports the download fallback when no share sheet exists", async () => {
      exportService.exportAndShare.mockResolvedValue(false);

      await component.shareExport();

      expect(component.feedback()).toEqual({
        tone: "ok",
        text: "Mixdown downloaded and share link copied",
      });
    });
  });

  describe("album sequencing", () => {
    const albumTrack = (id: string, title: string, durationSec: number) => ({
      id,
      title,
      fileName: `${title}.wav`,
      durationSec,
      buffer: { duration: durationSec } as any,
    });

    it("orders tracks, sets gaps, and downloads a matching CUE sheet", async () => {
      component.albumTracks.set([
        albumTrack("a", "Intro", 180),
        albumTrack("b", "Single", 240),
      ]);
      expect(component.albumTrackPlacements().map((track) => track.startSec)).toEqual([
        0, 182,
      ]);

      component.moveAlbumTrack(1, -1);
      expect(component.albumTrackPlacements().map((track) => track.title)).toEqual([
        "Single",
        "Intro",
      ]);

      component.moveAlbumTrack(0, 1);
      component.exportAlbumCue();

      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        "Demo_Set_album.cue",
      );
      const cueBlob = exportService.downloadBlob.mock.calls.at(-1)![0] as Blob;
      const cue = await readBlobText(cueBlob);
      expect(cue).toContain('FILE "Demo_Set_album.wav" WAVE');
      expect(cue).toContain('  TRACK 01 AUDIO');
      expect(cue).toContain('    INDEX 01 00:00:00');
      expect(cue).toContain('  TRACK 02 AUDIO');
    });

    const wavFile = (name: string, seconds: number, sampleRate = 8000): File => {
      const blob = makeWavBlob(seconds, sampleRate, 2) as any;
      return {
        name,
        size: blob.size,
        slice: blob.slice.bind(blob),
        arrayBuffer: blob.arrayBuffer.bind(blob),
      } as unknown as File;
    };

    it("queues readable WAV masters and exports one continuous album WAV", async () => {
      const decodeAudioData = jest.fn();
      const originalAudioContext = (globalThis as any).AudioContext;
      (globalThis as any).AudioContext = jest.fn().mockImplementation(() => ({
        decodeAudioData,
        close: jest.fn(),
      }));
      try {
        await component.addAlbumFiles({
          target: {
            files: [wavFile("Intro.wav", 1), wavFile("Single.wav", 0.5)],
            value: "",
          },
        } as unknown as Event);

        expect(component.albumTracks()).toHaveLength(2);
        expect(
          component.albumTracks().every((track) => !track.buffer && track.source),
        ).toBe(true);

        component.setAlbumGap({ target: { value: "1" } } as unknown as Event);
        await component.exportAlbumWav();

        expect(decodeAudioData).not.toHaveBeenCalled();
        expect(exportService.audioBufferToWav).not.toHaveBeenCalled();
        const call = exportService.downloadBlob.mock.calls.at(-1)!;
        expect(call[1]).toBe("Demo_Set_album.wav");
        const bytes = await readBlobBytes(call[0] as Blob);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
        expect(String.fromCharCode(...bytes.slice(8, 12))).toBe("WAVE");
        expect(view.getUint16(22, true)).toBe(2);
        expect(view.getUint32(24, true)).toBe(44100);
        // 1 s + 1 s gap + 0.5 s at 44.1 kHz stereo 16-bit.
        expect(view.getUint32(40, true)).toBe((44100 + 44100 + 22050) * 4);
        expect(bytes.byteLength).toBe(44 + (44100 + 44100 + 22050) * 4);
        expect(component.feedback()?.tone).toBe("ok");
      } finally {
        (globalThis as any).AudioContext = originalAudioContext;
      }
    });

    it("removes a track and clears the album", () => {
      component.albumTracks.set([
        albumTrack("a", "Intro", 180),
        albumTrack("b", "Single", 240),
      ]);
      component.removeAlbumTrack("a");
      expect(component.albumTracks().map((track) => track.id)).toEqual(["b"]);
      component.clearAlbum();
      expect(component.albumTracks()).toEqual([]);
    });
  });
});
