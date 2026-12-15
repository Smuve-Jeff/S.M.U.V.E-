import { AppDataSource } from "@/database/data-source";
import { StageRoomSetting } from "@/entities/StageRoomSetting";

/** Public shape the socket server stores and restores. */
export interface PersistedStageRoomSettings {
  roomId: string;
  hostId: string;
  locked: boolean;
  muted: string[];
}

/**
 * Older rows are treated as absent.
 *
 * A room that empties keeps its row so a restart can restore the host and the
 * lock. That cannot last forever: if the host never returns, the room must not
 * stay locked to everyone. After this window the next artist in hosts it.
 */
export const STAGE_ROOM_SETTINGS_MAX_AGE_MS = 24 * 60 * 60 * 1_000;

const MAX_MUTED = 64;

const readMuted = (raw: unknown): string[] => {
  try {
    const parsed = JSON.parse(typeof raw === "string" ? raw : "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === "string" && Boolean(value))
      .slice(0, MAX_MUTED);
  } catch {
    return [];
  }
};

/** Load one room's saved settings, or null when none are usable. */
export async function loadStageRoomSettings(
  roomId: string,
): Promise<PersistedStageRoomSettings | null> {
  if (!roomId) return null;
  const repo = AppDataSource.getRepository(StageRoomSetting);
  const row = await repo.findOne({ where: { roomId } });
  if (!row || !row.hostId) return null;
  const updatedAt = row.updatedAt ? new Date(row.updatedAt).getTime() : 0;
  if (!Number.isFinite(updatedAt) || Date.now() - updatedAt > STAGE_ROOM_SETTINGS_MAX_AGE_MS) {
    // Read-time cleanup: the caller is about to create fresh settings for this
    // room, so the stale row can go now instead of living in the table forever.
    try {
      await repo.delete({ roomId });
    } catch (err) {
      // A failed cleanup must not block the join; the row is ignored anyway.
      console.error("Stage room settings expiry cleanup error:", err);
    }
    return null;
  }
  return {
    roomId,
    hostId: String(row.hostId).slice(0, 80),
    locked: row.locked === true,
    muted: readMuted(row.mutedJson),
  };
}

/** Insert or replace one room's settings. */
export async function saveStageRoomSettings(
  settings: PersistedStageRoomSettings,
): Promise<void> {
  if (!settings.roomId || !settings.hostId) return;
  const repo = AppDataSource.getRepository(StageRoomSetting);
  await repo.upsert(
    {
      roomId: settings.roomId.slice(0, 32),
      hostId: settings.hostId.slice(0, 80),
      locked: settings.locked === true,
      mutedJson: JSON.stringify(
        [...new Set(settings.muted)]
          .filter((value) => typeof value === "string" && Boolean(value))
          .slice(0, MAX_MUTED),
      ),
      updatedAt: new Date(),
    },
    ["roomId"],
  );
}
