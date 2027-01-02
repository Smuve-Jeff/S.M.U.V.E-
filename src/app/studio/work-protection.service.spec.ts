import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { AuthService } from "../services/auth.service";
import { InteractionDialogService } from "../services/interaction-dialog.service";
import { SnackbarService } from "../services/snackbar.service";
import { ProjectWorkspaceService } from "./project-workspace.service";
import { StudioTelemetryService } from "./studio-telemetry.service";
import { WorkProtectionService } from "./work-protection.service";

describe("WorkProtectionService", () => {
  const workspace = {
    isDirty: signal(false),
    isSaving: signal(false),
    persistenceError: signal(""),
    autoSave: jest.fn(),
    waitForSaveToFinish: jest.fn(),
  };
  const dialog = { confirm: jest.fn() };
  const snackbar = { error: jest.fn() };
  const telemetry = { trackEvent: jest.fn() };
  let service: WorkProtectionService;

  beforeEach(() => {
    jest.clearAllMocks();
    workspace.isDirty.set(false);
    workspace.isSaving.set(false);
    workspace.persistenceError.set("");
    workspace.autoSave.mockResolvedValue(true);
    workspace.waitForSaveToFinish.mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        WorkProtectionService,
        { provide: ProjectWorkspaceService, useValue: workspace },
        { provide: AuthService, useValue: { isGuest: () => false } },
        { provide: InteractionDialogService, useValue: dialog },
        { provide: SnackbarService, useValue: snackbar },
        { provide: StudioTelemetryService, useValue: telemetry },
      ],
    });
    service = TestBed.inject(WorkProtectionService);
  });

  it("waits for a running save, then replaces once the workspace is clean", async () => {
    workspace.isDirty.set(true);
    workspace.isSaving.set(true);
    // autoSave returns false while a save is running; the gate must not use it.
    workspace.autoSave.mockResolvedValue(false);
    let releaseSave!: () => void;
    workspace.waitForSaveToFinish.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseSave = () => {
            workspace.isSaving.set(false);
            workspace.isDirty.set(false);
            resolve();
          };
        }),
    );

    const pending = service.preserveBeforeReplace("open_set");
    await Promise.resolve();

    expect(workspace.waitForSaveToFinish).toHaveBeenCalled();
    expect(workspace.autoSave).not.toHaveBeenCalled();
    expect(dialog.confirm).not.toHaveBeenCalled();
    expect(snackbar.error).not.toHaveBeenCalled();

    releaseSave();
    await expect(pending).resolves.toBe(true);
    expect(workspace.autoSave).not.toHaveBeenCalled();
    expect(snackbar.error).not.toHaveBeenCalled();
  });

  it("still refuses when the running save left the sketch dirty and autoSave fails", async () => {
    workspace.isDirty.set(true);
    workspace.isSaving.set(true);
    workspace.autoSave.mockResolvedValue(false);
    workspace.persistenceError.set("Quota exceeded");
    workspace.waitForSaveToFinish.mockImplementation(async () => {
      workspace.isSaving.set(false);
    });

    await expect(service.preserveBeforeReplace("template")).resolves.toBe(
      false,
    );

    expect(workspace.autoSave).toHaveBeenCalled();
    expect(snackbar.error).toHaveBeenCalledWith(
      expect.stringContaining("Nothing was replaced"),
    );
  });
});
