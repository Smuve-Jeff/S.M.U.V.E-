import { AppDataSource } from "@/database/data-source";
import {
  STAGE_ROOM_SETTINGS_MAX_AGE_MS,
  loadStageRoomSettings,
  saveStageRoomSettings,
} from "./stage-room-settings.service";

jest.mock("@/database/data-source", () => ({
  AppDataSource: { getRepository: jest.fn() },
}));

const repo = { findOne: jest.fn(), upsert: jest.fn(), delete: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(AppDataSource.getRepository).mockReturnValue(repo as never);
});

describe("stage room settings store", () => {
  it("returns null when the room has no saved row", async () => {
    repo.findOne.mockResolvedValue(null);
    await expect(loadStageRoomSettings("stage-a")).resolves.toBeNull();
  });

  it("restores the host, lock and mute list from a row", async () => {
    repo.findOne.mockResolvedValue({
      roomId: "stage-a",
      hostId: 42,
      locked: true,
      mutedJson: '["7","8"]',
      updatedAt: new Date(),
    });

    await expect(loadStageRoomSettings("stage-a")).resolves.toEqual({
      roomId: "stage-a",
      hostId: "42",
      locked: true,
      muted: ["7", "8"],
    });
  });

  it("ignores an unreadable mute list instead of failing the join", async () => {
    repo.findOne.mockResolvedValue({
      roomId: "stage-a",
      hostId: "1",
      locked: false,
      mutedJson: "not json",
      updatedAt: new Date(),
    });

    await expect(loadStageRoomSettings("stage-a")).resolves.toEqual(
      expect.objectContaining({ muted: [] }),
    );
  });

  it("treats an old row as absent so a dead host cannot hold a room forever", async () => {
    repo.findOne.mockResolvedValue({
      roomId: "stage-a",
      hostId: "1",
      locked: true,
      mutedJson: "[]",
      updatedAt: new Date(Date.now() - STAGE_ROOM_SETTINGS_MAX_AGE_MS - 1_000),
    });

    await expect(loadStageRoomSettings("stage-a")).resolves.toBeNull();
    expect(repo.delete).toHaveBeenCalledWith({ roomId: "stage-a" });
  });

  it("still returns null when deleting the expired row fails", async () => {
    repo.findOne.mockResolvedValue({
      roomId: "stage-a",
      hostId: "1",
      locked: true,
      mutedJson: "[]",
      updatedAt: new Date(Date.now() - STAGE_ROOM_SETTINGS_MAX_AGE_MS - 1_000),
    });
    repo.delete.mockRejectedValueOnce(new Error("database unavailable"));
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(loadStageRoomSettings("stage-a")).resolves.toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("does not delete a fresh row", async () => {
    repo.findOne.mockResolvedValue({
      roomId: "stage-a",
      hostId: "1",
      locked: false,
      mutedJson: "[]",
      updatedAt: new Date(),
    });

    await loadStageRoomSettings("stage-a");
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it("upserts a row with a deduplicated mute list", async () => {
    repo.upsert.mockResolvedValue(undefined);

    await saveStageRoomSettings({
      roomId: "stage-a",
      hostId: "1",
      locked: true,
      muted: ["7", "7", "8"],
    });

    expect(repo.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId: "stage-a",
        hostId: "1",
        locked: true,
        mutedJson: '["7","8"]',
      }),
      ["roomId"],
    );
  });

  it("refuses to save a row without a room or host", async () => {
    await saveStageRoomSettings({ roomId: "", hostId: "1", locked: false, muted: [] });
    await saveStageRoomSettings({ roomId: "stage-a", hostId: "", locked: false, muted: [] });
    expect(repo.upsert).not.toHaveBeenCalled();
  });
});
