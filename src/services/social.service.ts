import { AppDataSource } from "@/database/data-source";
import {
  UserProfile,
  Friend,
  DirectMessage,
  GameChallenge,
  Notification,
  UserBlock,
  RoomMessage,
} from "@/entities";
import { AppError, stampProfileOwner } from "@/lib";
import type { AuthUser } from "@/types";

const repo = () => ({
  profiles: AppDataSource.getRepository(UserProfile),
  friends: AppDataSource.getRepository(Friend),
  messages: AppDataSource.getRepository(DirectMessage),
  challenges: AppDataSource.getRepository(GameChallenge),
  notifications: AppDataSource.getRepository(Notification),
  blocks: AppDataSource.getRepository(UserBlock),
  roomMessages: AppDataSource.getRepository(RoomMessage),
});

// ─── Profiles ────────────────────────────────────────────────────────────────

/** GET /api/profile/:userId — raw profile_data JSON (404 when absent). */
export const getProfile = async (userId: string): Promise<unknown> => {
  const row = await repo().profiles.findOneBy({ userId });
  if (!row) throw new AppError(404, "Profile not found");
  // The row id is the owner. A stale stamp from before it was checked must not
  // reach the client, where it would block every subsequent save.
  return stampProfileOwner(row.profileData, userId);
};

/** POST /api/profile — upsert { userId, profileData }. */
export const saveProfile = async (input: {
  userId: string;
  profileData: unknown;
}): Promise<{ success: boolean }> => {
  const existing = await repo().profiles.findOneBy({ userId: input.userId });
  if (existing) {
    existing.profileData = input.profileData as Record<string, unknown>;
    await repo().profiles.save(existing);
  } else {
    await repo().profiles.save(
      repo().profiles.create({
        userId: input.userId,
        profileData: input.profileData as Record<string, unknown>,
      }),
    );
  }
  return { success: true };
};

// ─── User search / featured ──────────────────────────────────────────────────

export interface OnlineUserRow {
  userId: string;
  artistName?: string;
  primaryGenre?: string;
  avatarImage?: string;
  location?: string;
  eliteScore?: number;
  squadCount?: number;
  profileSetupCompleted?: boolean;
  online?: boolean;
}

// ─── Blocklist ───────────────────────────────────────────────────────────────
// Directional rows in `user_blocks`. Enforcement is MUTUAL: a block in either
// direction suppresses user-to-user delivery (DMs, challenges, voice signals,
// invites). A short-lived in-memory cache keeps socket hot-path lookups off
// the database; REST block/unblock invalidates it immediately.

const BLOCK_CACHE_TTL_MS = 30_000;
const blockCache = new Map<string, Set<string>>();
let blockCacheLoadedAt = 0;

/** Drop the in-memory block cache (called by block/unblock write paths). */
export const invalidateBlockCache = (): void => {
  blockCache.clear();
  blockCacheLoadedAt = 0;
};

/** Load all directional block rows into the cache (TTL-bounded). */
const loadBlockedPairs = async (): Promise<Map<string, Set<string>>> => {
  if (
    blockCacheLoadedAt &&
    Date.now() - blockCacheLoadedAt < BLOCK_CACHE_TTL_MS
  ) {
    return blockCache;
  }
  const rows = await AppDataSource.createQueryBuilder()
    .select([`b.user_id as "userId"`, `b.blocked_user_id as "blockedUserId"`])
    .from("user_blocks", "b")
    .getRawMany();
  blockCache.clear();
  for (const row of rows) {
    const set = blockCache.get(String(row.userId)) ?? new Set<string>();
    set.add(String(row.blockedUserId));
    blockCache.set(String(row.userId), set);
  }
  blockCacheLoadedAt = Date.now();
  return blockCache;
};

/** Does `userId` block `targetId`? (directional) */
export const isUserBlocked = async (
  userId: string,
  targetId: string,
): Promise<boolean> => {
  if (userId === targetId) return false;
  const cache = await loadBlockedPairs();
  return cache.get(userId)?.has(targetId) ?? false;
};

/** Mutual check: blocked in EITHER direction. */
export const isEitherBlocked = async (
  a: string,
  b: string,
): Promise<boolean> => {
  if (a === b) return false;
  const cache = await loadBlockedPairs();
  return (cache.get(a)?.has(b) ?? false) || (cache.get(b)?.has(a) ?? false);
};

/** PUT /api/users/:userId/blocks/:blockedUserId */
export const blockUser = async (
  userId: string,
  blockedUserId: string,
): Promise<{ success: boolean; blockedUserId: string }> => {
  if (userId === blockedUserId) {
    throw new AppError(400, "Cannot block yourself");
  }
  // Entity-property keys (not snake_case column names): TypeORM validates
  // raw insert values against the entity metadata, so column-name keys are
  // silently dropped and every column is emitted as DEFAULT (NOT NULL
  // violation). Property names map through the metadata to real columns.
  await repo()
    .blocks.createQueryBuilder()
    .insert()
    .values({ userId, blockedUserId })
    .orIgnore()
    .execute();
  invalidateBlockCache();
  // A pending request is no longer actionable between blocked users. Remove
  // both directions and their notifications; accepted friendships stay hidden
  // by filterBlocked so an unblock restores them.
  try {
    await AppDataSource.createQueryBuilder()
      .delete()
      .from("friends")
      .where(
        "status = 'pending' AND ((user_id = :userId AND friend_id = :blockedUserId) OR (user_id = :blockedUserId AND friend_id = :userId))",
        { userId, blockedUserId },
      )
      .execute();
  } catch (err) {
    console.error("Block pending-request cleanup failed:", err);
  }
  try {
    await clearFriendRequestNotifications(userId, blockedUserId);
  } catch (err) {
    console.error("Block friend-request notification cleanup failed:", err);
  }
  return { success: true, blockedUserId };
};

/** DELETE /api/users/:userId/blocks/:blockedUserId */
export const unblockUser = async (
  userId: string,
  blockedUserId: string,
): Promise<{ success: boolean; blockedUserId: string }> => {
  await AppDataSource.createQueryBuilder()
    .delete()
    .from("user_blocks")
    .where("user_id = :a AND blocked_user_id = :b", {
      a: userId,
      b: blockedUserId,
    })
    .execute();
  invalidateBlockCache();
  return { success: true, blockedUserId };
};

/** GET /api/users/:userId/blocks */
export const listBlockedUsers = async (
  userId: string,
): Promise<OnlineUserRow[]> => {
  // LEFT JOIN user_profiles so a block is never invisible: a blocked user who
  // hasn't saved a profile yet (no user_profiles row) must still appear in the
  // list (falling back to their account name) — otherwise a successful PUT would
  // silently vanish from GET and be impossible to unblock from the UI.
  const rows = await AppDataSource.createQueryBuilder()
    .select([
      `b.blocked_user_id as "userId"`,
      `u.profile_data->>'artistName' as "artistName"`,
      `u.profile_data->>'primaryGenre' as "primaryGenre"`,
      `u.profile_data->>'avatarImage' as "avatarImage"`,
      `u.profile_data->>'location' as "location"`,
      `usr.name as "fallbackName"`,
    ])
    .from("user_blocks", "b")
    .leftJoin("user_profiles", "u", "b.blocked_user_id = u.user_id")
    .leftJoin("users", "usr", "b.blocked_user_id = usr.id::text")
    .where("b.user_id = :userId", { userId })
    .orderBy("b.created_at", "DESC")
    .getRawMany();
  return rows.map((row) => ({
    userId: String(row.userId),
    artistName: row.artistName || row.fallbackName || undefined,
    primaryGenre: row.primaryGenre || undefined,
    avatarImage: row.avatarImage || undefined,
    location: row.location || undefined,
  }));
};

/**
 * Strip blocked pairs from a discovery list in EITHER direction. Filtering
 * only the actor's own blocks left the blocked user able to see the blocker
 * in friends, search, and featured results.
 */
export const filterBlocked = async (
  userId: string,
  users: OnlineUserRow[],
): Promise<OnlineUserRow[]> => {
  const cache = await loadBlockedPairs();
  const hidden = new Set<string>(cache.get(userId) ?? []);
  for (const [otherId, blocked] of cache) {
    if (blocked.has(userId)) hidden.add(otherId);
  }
  if (hidden.size === 0) return users;
  return users.filter((user) => !hidden.has(String(user.userId)));
};

const profileToOnlineUser = (
  p: UserProfile,
  extra: Partial<OnlineUserRow> = {},
): OnlineUserRow => {
  const d = (p.profileData ?? {}) as Record<string, unknown>;
  const security = (d.settings as any)?.security ?? {};
  const shareProfile = security.shareProfileInDiscovery !== false;
  const hideSensitive = security.hideSensitiveProfileDetails !== false;
  const eliteScore = Number(d.eliteScore);
  const squadCount = Number(d.squadCount);
  return {
    userId: p.userId,
    artistName: shareProfile ? (d.artistName as string) || undefined : undefined,
    primaryGenre: shareProfile ? (d.primaryGenre as string) || undefined : undefined,
    avatarImage: shareProfile ? (d.avatarImage as string) || undefined : undefined,
    location: shareProfile && !hideSensitive ? (d.location as string) || undefined : undefined,
    ...(shareProfile && Number.isFinite(eliteScore) ? { eliteScore } : {}),
    ...(shareProfile && Number.isFinite(squadCount) ? { squadCount } : {}),
    profileSetupCompleted: d.profileSetupCompleted === true,
    ...extra,
  };
};

/** GET /api/users/search?q=&location= */
export const searchUsers = async (opts: {
  q?: string;
  location?: string;
  actorUserId?: string;
}): Promise<OnlineUserRow[]> => {
  const qb = repo().profiles.createQueryBuilder("p");
  qb.andWhere(
    `COALESCE(p.profile_data->'settings'->'security'->>'allowCollaboratorDiscovery', 'true') <> 'false'`,
  );
  // A hidden discovery profile must not surface at all: blanking the name in
  // the response still exposed the account id and made search results look
  // broken. Excluding the row is what the setting promises.
  qb.andWhere(
    `COALESCE(p.profile_data->'settings'->'security'->>'shareProfileInDiscovery', 'true') <> 'false'`,
  );
  if (opts.q && typeof opts.q === "string") {
    qb.andWhere(
      `(p.profile_data->>'artistName' ILIKE :q OR p.profile_data->>'primaryGenre' ILIKE :q OR (COALESCE(p.profile_data->'settings'->'security'->>'hideSensitiveProfileDetails', 'true') = 'false' AND p.profile_data->>'location' ILIKE :q))`,
      { q: `%${opts.q}%` },
    );
  }
  if (opts.location && typeof opts.location === "string") {
    qb.andWhere(
      `(p.profile_data->'settings'->'security'->>'hideSensitiveProfileDetails' = 'false' AND p.profile_data->>'location' ILIKE :loc)`,
      { loc: `%${opts.location}%` },
    );
  }
  qb.orderBy(`(p.profile_data->>'eliteScore')::int`, "DESC", "NULLS LAST").take(
    20,
  );
  const rows = await qb.getMany();
  return filterBlocked(
    opts.actorUserId || "",
    rows.map((r) => profileToOnlineUser(r)),
  );
};

/** GET /api/users/featured */
export const featuredUsers = async (
  actorUserId?: string,
): Promise<OnlineUserRow[]> => {
  const rows = await repo()
    .profiles.createQueryBuilder("p")
    .where(`p.profile_data->>'profileSetupCompleted' = 'true'`)
    .andWhere(`p.profile_data->>'artistName' != 'Incognito'`)
    .andWhere(
      `COALESCE(p.profile_data->'settings'->'security'->>'allowCollaboratorDiscovery', 'true') <> 'false'`,
    )
    .andWhere(
      `COALESCE(p.profile_data->'settings'->'security'->>'shareProfileInDiscovery', 'true') <> 'false'`,
    )
    .orderBy("p.updated_at", "DESC")
    .take(10)
    .getMany();
  return filterBlocked(
    actorUserId || "",
    rows.map((r) => profileToOnlineUser(r)),
  );
};

// ─── Friends ─────────────────────────────────────────────────────────────────

export interface FriendRow extends OnlineUserRow {
  status?: string;
  /**
   * `outgoing` when the caller sent the pending request, `incoming` when the
   * other user did. Absent for accepted friends.
   */
  direction?: "incoming" | "outgoing";
}

/**
 * GET /api/users/:userId/friends
 *
 * Returns accepted friends, the caller's outgoing pending requests, and the
 * incoming pending requests other users sent. Previously only rows owned by
 * the caller were read, so a recipient never saw a friend request at all while
 * the sender was offered APPROVE/DENY on their own request.
 */
export const listFriends = async (userId: string): Promise<FriendRow[]> => {
  // LEFT JOIN user_profiles: a friend who hasn't saved a profile yet must still
  // appear (falling back to their account name) instead of being silently
  // dropped from the list by an INNER JOIN.
  const outgoingRows = await AppDataSource.createQueryBuilder()
    .select([
      `COALESCE(u.user_id, usr.id::text) as "userId"`,
      `u.profile_data->>'artistName' as "artistName"`,
      `u.profile_data->>'primaryGenre' as "primaryGenre"`,
      `u.profile_data->>'avatarImage' as "avatarImage"`,
      `u.profile_data->>'location' as "location"`,
      `usr.name as "fallbackName"`,
      `f.status as "status"`,
    ])
    .from("friends", "f")
    .leftJoin("user_profiles", "u", "f.friend_id = u.user_id")
    .leftJoin("users", "usr", "f.friend_id = usr.id::text")
    .where("f.user_id = :userId", { userId })
    .getRawMany();

  // Pending rows addressed TO this user are the incoming requests. Accepted /
  // declined reverse rows are not listed: an accepted friendship already has
  // the caller's own row, and declined requests are deleted.
  const incomingRows = await AppDataSource.createQueryBuilder()
    .select([
      `f.user_id as "userId"`,
      `u.profile_data->>'artistName' as "artistName"`,
      `u.profile_data->>'primaryGenre' as "primaryGenre"`,
      `u.profile_data->>'avatarImage' as "avatarImage"`,
      `u.profile_data->>'location' as "location"`,
      `usr.name as "fallbackName"`,
      `f.status as "status"`,
    ])
    .from("friends", "f")
    .leftJoin("user_profiles", "u", "f.user_id = u.user_id")
    .leftJoin("users", "usr", "f.user_id = usr.id::text")
    .where("f.friend_id = :userId AND f.status = 'pending'", { userId })
    .getRawMany();

  const byId = new Map<string, FriendRow>();
  for (const r of outgoingRows) {
    if (!r.userId) continue;
    const id = String(r.userId);
    byId.set(id, {
      userId: id,
      artistName: r.artistName || r.fallbackName || undefined,
      primaryGenre: r.primaryGenre || undefined,
      avatarImage: r.avatarImage || undefined,
      location: r.location || undefined,
      status: r.status || undefined,
      ...(r.status === "pending"
        ? { direction: "outgoing" as const }
        : {}),
    });
  }
  for (const r of incomingRows) {
    if (!r.userId) continue;
    const id = String(r.userId);
    if (byId.has(id)) continue;
    byId.set(id, {
      userId: id,
      artistName: r.artistName || r.fallbackName || undefined,
      primaryGenre: r.primaryGenre || undefined,
      avatarImage: r.avatarImage || undefined,
      location: r.location || undefined,
      status: r.status || undefined,
      direction: "incoming",
    });
  }
  return filterBlocked(userId, [...byId.values()]);
};

/** POST /api/users/:userId/friends/:friendId */
export const addFriend = async (
  userId: string,
  friendId: string,
): Promise<{ success: boolean; requested?: boolean; accepted?: boolean }> => {
  if (userId === friendId) {
    throw new AppError(400, "Cannot friend yourself");
  }
  // Blocks are mutual for delivery. A friend request must not be a way around
  // that, whether the sender or the recipient placed the block.
  if (await isEitherBlocked(userId, friendId)) {
    throw new AppError(403, "Cannot send a friend request to a blocked player");
  }
  const existing = await repo().friends.findOneBy({ userId, friendId });
  if (existing) return { success: true };

  const reverse = await repo().friends.findOneBy({ userId: friendId, friendId: userId });
  if (reverse?.status === "accepted") {
    // Repair a half-written friendship instead of creating a pending request
    // against someone who is already a friend.
    await upsertFriend({ userId, friendId, status: "accepted" });
    return { success: true, accepted: true };
  }
  if (reverse?.status === "pending") {
    // Both users asked for each other: accept instead of leaving two pending
    // rows that each side sees with the wrong direction.
    reverse.status = "accepted";
    await repo().friends.save(reverse);
    await upsertFriend({ userId, friendId, status: "accepted" });
    return { success: true, accepted: true };
  }

  await repo().friends.save(
    repo().friends.create({ userId, friendId, status: "pending" }),
  );
  return { success: true, requested: true };
};

// Upsert the reverse row with ENTITY-PROPERTY keys (column-name keys would
// be dropped by TypeORM's metadata validation and inserted as DEFAULT).
const upsertFriend = async (params: {
  userId: string;
  friendId: string;
  status: string;
}): Promise<void> => {
  await AppDataSource.createQueryBuilder()
    .insert()
    .into("friends")
    .values({
      userId: params.userId,
      friendId: params.friendId,
      status: params.status,
    })
    // Insert values map via entity PROPERTY names; orUpdate arrays are
    // emitted verbatim, so they must be DATABASE column names.
    .orUpdate(["status"], ["user_id", "friend_id"])
    .execute();
};

const FRIEND_STATUSES = ["pending", "accepted", "declined"] as const;

/** PATCH /api/users/:userId/friends/:friendId — { status } */
export const respondToFriendRequest = async (
  userId: string,
  friendId: string,
  status: string,
): Promise<{ success: boolean; message?: string }> => {
  if (!FRIEND_STATUSES.includes(status as (typeof FRIEND_STATUSES)[number])) {
    throw new AppError(
      400,
      "Invalid status. Must be pending, accepted, or declined.",
    );
  }

  // Only the recipient can answer a request. The request row lives on the
  // sender's side (`sender -> recipient`), so the caller must have a matching
  // pending row addressed to them. Without this check the sender could PATCH
  // their own outgoing request straight to accepted.
  const reverse = await repo().friends.findOneBy({
    userId: friendId,
    friendId: userId,
  });
  if (!reverse || reverse.status !== "pending") {
    throw new AppError(404, "No pending friend request");
  }

  if (status === "declined") {
    await AppDataSource.createQueryBuilder()
      .delete()
      .from("friends")
      .where(
        `(user_id = :a AND friend_id = :b) OR (user_id = :b AND friend_id = :a)`,
        { a: friendId, b: userId },
      )
      .execute();
    return { success: true, message: "Connection declined." };
  }

  reverse.status = status;
  await repo().friends.save(reverse);
  await upsertFriend({ userId, friendId, status });
  return { success: true };
};

/** DELETE /api/users/:userId/friends/:friendId */
export const removeFriend = async (
  userId: string,
  friendId: string,
): Promise<{ success: boolean }> => {
  await AppDataSource.createQueryBuilder()
    .delete()
    .from("friends")
    .where(
      `(user_id = :a AND friend_id = :b) OR (user_id = :b AND friend_id = :a)`,
      { a: userId, b: friendId },
    )
    .execute();
  return { success: true };
};

// ─── Direct messages ─────────────────────────────────────────────────────────

/** GET /api/users/:userId/messages/:friendId — full 2-way thread. */
export const listMessageThread = async (
  userId: string,
  friendId: string,
): Promise<Array<Record<string, unknown>>> => {
  const qb = await AppDataSource.createQueryBuilder()
    .select([
      `m.from_user_id as "fromUserId"`,
      `m.to_user_id as "toUserId"`,
      `m.message as "message"`,
      `m.timestamp as "timestamp"`,
    ])
    .from("direct_messages", "m")
    .where(
      `(m.from_user_id = :a AND m.to_user_id = :b) OR (m.from_user_id = :b AND m.to_user_id = :a)`,
      { a: userId, b: friendId },
    )
    .orderBy("m.timestamp", "ASC")
    .limit(100)
    .getRawMany();
  return qb;
};

/** Insert a DM (socket + REST both route here). */
export const persistMessage = async (input: {
  fromUserId: string;
  toUserId: string;
  message: string;
}): Promise<DirectMessage> => {
  return repo().messages.save(repo().messages.create(input));
};

// ─── Challenges ──────────────────────────────────────────────────────────────

export interface ChallengeRow {
  id: number;
  fromUserId: string;
  fromUserName?: string | null;
  toUserId: string;
  gameId: string;
  gameName?: string | null;
  message?: string | null;
  status: string;
  timestamp: number;
  /** True only for the request that inserted this row; used to avoid duplicate notifications. */
  isNew?: boolean;
}

const challengeToRow = (c: GameChallenge): ChallengeRow => ({
  id: c.id,
  fromUserId: c.fromUserId,
  fromUserName: c.fromUserName,
  toUserId: c.toUserId,
  gameId: c.gameId,
  gameName: c.gameTitle || c.gameId,
  message: c.message,
  status: c.status,
  timestamp: new Date(c.createdAt).getTime(),
});

const expireStaleChallenges = async (userId: string): Promise<void> => {
  await AppDataSource.createQueryBuilder()
    .update("game_challenges")
    // Property keys — TypeORM throws on column-name keys (e.g. updated_at)
    // for entity-backed updates.
    .set({ status: "expired", updatedAt: new Date() })
    .where(
      `status = 'pending' AND to_user_id = :userId AND created_at < (CURRENT_TIMESTAMP - INTERVAL '7 days')`,
      { userId },
    )
    .execute();
};

/** GET /api/users/:userId/challenges?status= */
export const listChallenges = async (
  userId: string,
  status?: string,
): Promise<ChallengeRow[]> => {
  await expireStaleChallenges(userId);
  const qb = repo()
    .challenges.createQueryBuilder("c")
    .where("(c.to_user_id = :userId OR c.from_user_id = :userId)", { userId })
    .orderBy("c.created_at", "DESC")
    .take(50);
  if (["pending", "accepted", "declined", "expired"].includes(status || "")) {
    qb.andWhere("c.status = :status", { status });
  }
  const rows = await qb.getMany();
  return rows.map(challengeToRow);
};

/**
 * POST /api/users/:userId/challenges — { toUserId, gameId, gameName }
 *
 * Dedupe: a player may hold at most ONE pending challenge against a given
 * opponent for a given game. App-level check returns the existing record;
 * the partial unique index (migration 1786243200005) is the hard guard
 * against concurrent double-submits (socket + REST racing).
 */
export const createChallenge = async (
  fromUserId: string,
  fromUserName: string | undefined,
  input: {
    toUserId: string;
    gameId: string;
    gameName?: string;
    message?: string;
  },
): Promise<ChallengeRow> => {
  if (
    typeof input.toUserId !== "string" ||
    !input.toUserId.trim() ||
    typeof input.gameId !== "string" ||
    !input.gameId.trim()
  ) {
    throw new AppError(400, "toUserId and gameId are required");
  }
  const toUserId = input.toUserId.trim();
  const gameId = input.gameId.trim();
  if (fromUserId === toUserId) {
    throw new AppError(400, "Cannot challenge yourself");
  }
  input = { ...input, toUserId, gameId };
  if (
    input.gameId.length > 255 ||
    (typeof input.gameName === "string" && input.gameName.length > 255) ||
    (input.gameName != null && typeof input.gameName !== "string")
  ) {
    throw new AppError(
      400,
      "gameId and gameName must be valid strings of 255 characters or fewer",
    );
  }
  if (
    (typeof input.message === "string" && input.message.length > 2000) ||
    (input.message != null && typeof input.message !== "string")
  ) {
    throw new AppError(400, "message must be 2000 characters or fewer");
  }
  // Mutual blocklist: either direction blocks challenge delivery.
  if (await isEitherBlocked(fromUserId, input.toUserId)) {
    throw new AppError(403, "Cannot challenge a blocked user");
  }
  const gameTitle =
    typeof input.gameName === "string" && input.gameName.trim()
      ? input.gameName.trim()
      : input.gameId;
  const existing = await repo()
    .challenges.createQueryBuilder("c")
    .where(
      `c.from_user_id = :from AND c.to_user_id = :to AND c.game_id = :game AND c.status = 'pending'`,
      { from: fromUserId, to: input.toUserId, game: input.gameId },
    )
    .getOne();
  if (existing) return { ...challengeToRow(existing), isNew: false };
  try {
    const saved = await repo().challenges.save(
      repo().challenges.create({
        fromUserId,
        fromUserName: fromUserName || null,
        toUserId: input.toUserId,
        gameId: input.gameId,
        gameTitle,
        message: input.message?.trim() || null,
        status: "pending",
      }),
    );
    return { ...challengeToRow(saved), isNew: true };
  } catch (err) {
    // Unique-violation race (socket + REST fired concurrently): return the
    // row the other writer won with instead of surfacing a 500.
    const winner = await repo()
      .challenges.createQueryBuilder("c")
      .where(
        `c.from_user_id = :from AND c.to_user_id = :to AND c.game_id = :game AND c.status = 'pending'`,
        { from: fromUserId, to: input.toUserId, game: input.gameId },
      )
      .getOne();
    if (winner) return { ...challengeToRow(winner), isNew: false };
    throw err;
  }
};

/** POST /api/users/:userId/challenges/:challengeId/respond — { status } */
export const respondToChallenge = async (
  challengeId: number,
  status: string,
  userId?: string,
): Promise<ChallengeRow> => {
  if (!["accepted", "declined"].includes(status)) {
    throw new AppError(400, "status must be accepted or declined");
  }
  const challenge = await repo().challenges.findOneBy({ id: challengeId });
  if (!challenge) throw new AppError(404, "Challenge not found");
  // Only the challenge recipient may resolve it — anyone else gets a 403
  // even if they can name the challenge id.
  if (userId && challenge.toUserId !== userId) {
    throw new AppError(403, "Only the challenge recipient may respond");
  }
  // A block placed AFTER the challenge was issued must still prevent the
  // match from forming — otherwise blocking someone wouldn't stop them from
  // accepting an old challenge and dragging both sides into a shared lobby.
  if (await isEitherBlocked(challenge.fromUserId, challenge.toUserId)) {
    throw new AppError(
      403,
      "Cannot respond to a challenge from a blocked user",
    );
  }
  if (challenge.status !== "pending") {
    if (challenge.status === status) return challengeToRow(challenge);
    throw new AppError(409, "Challenge has already been resolved");
  }

  // Resolve atomically. A read-then-save lets simultaneous accept/decline
  // requests overwrite one another and can provision conflicting match state.
  const respondedAt = new Date();
  const result = await repo()
    .challenges.createQueryBuilder()
    .update(GameChallenge)
    .set({ status, respondedAt, updatedAt: respondedAt })
    .where(
      "id = :challengeId AND to_user_id = :userId AND status = 'pending'",
      { challengeId, userId: challenge.toUserId },
    )
    .execute();
  if (!result.affected) {
    // A concurrent identical response is idempotent; a conflicting response
    // is not. Re-read once rather than emitting a false success to the client.
    const current = await repo().challenges.findOneBy({ id: challengeId });
    if (current?.status === status) return challengeToRow(current);
    throw new AppError(409, "Challenge has already been resolved");
  }

  return challengeToRow({
    ...challenge,
    status,
    respondedAt,
    updatedAt: respondedAt,
  });
};

// ─── Room chat (persisted) ──────────────────────────────────────────────────

export interface RoomMessageRow {
  id: number;
  roomId: string;
  userId: string;
  userName: string;
  message: string;
  timestamp: number;
}

const roomMessageToRow = (m: RoomMessage): RoomMessageRow => ({
  id: m.id,
  roomId: m.roomId,
  userId: m.userId,
  userName: m.userName ?? m.userId,
  message: m.message,
  timestamp: new Date(m.createdAt).getTime(),
});

/** Persist a room-chat message (socket handler routes here). */
export const persistRoomMessage = async (input: {
  roomId: string;
  userId: string;
  userName?: string;
  message: string;
}): Promise<RoomMessageRow> => {
  const saved = await repo().roomMessages.save(
    repo().roomMessages.create({
      roomId: input.roomId,
      userId: input.userId,
      userName: input.userName ?? null,
      message: input.message,
    }),
  );
  return roomMessageToRow(saved);
};

/** Recent room history, oldest-first (cap 200). */
export const listRoomMessages = async (
  roomId: string,
  limit = 50,
): Promise<RoomMessageRow[]> => {
  const capped = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
  const rows = await repo().roomMessages.find({
    where: { roomId },
    order: { createdAt: "DESC" },
    take: capped,
  });
  return rows.reverse().map(roomMessageToRow);
};

// ─── Notifications ───────────────────────────────────────────────────────────

export interface NotificationRow {
  id: number;
  type: string;
  title: string;
  body: string;
  payload: unknown;
  read: boolean;
  timestamp: number;
}

const notificationToRow = (n: Notification): NotificationRow => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  payload: n.payload ?? {},
  read: n.isRead,
  timestamp: new Date(n.createdAt).getTime(),
});

/** GET /api/users/:userId/notifications?unreadOnly= */
export const listNotifications = async (
  userId: string,
  unreadOnly = false,
): Promise<NotificationRow[]> => {
  const rows = await repo().notifications.find({
    where: unreadOnly ? { userId, isRead: false } : { userId },
    order: { createdAt: "DESC" },
    take: 30,
  });
  return rows.map(notificationToRow);
};

/** POST /api/users/:userId/notifications/:notifId/read */
export const markNotificationRead = async (
  userId: string,
  notifId: number,
): Promise<{ success: boolean }> => {
  const result = await AppDataSource.createQueryBuilder()
    .update("notifications")
    // Property key (isRead) — see note in expireStaleChallenges.
    .set({ isRead: true })
    .where("id = :id AND user_id = :userId", { id: notifId, userId })
    .execute();
  if (!result.affected) {
    throw new AppError(404, "Notification not found");
  }
  return { success: true };
};

/**
 * Mark every unread studio-session invite for one session read. Called when
 * the invited producer joins, so a reconnect never replays the invite banner.
 */
export const markStudioSessionInviteNotificationsRead = async (
  userId: string,
  sessionId: string,
): Promise<{ success: boolean; updated: number }> => {
  if (!userId || !sessionId) return { success: true, updated: 0 };
  const result = await AppDataSource.createQueryBuilder()
    .update("notifications")
    .set({ isRead: true })
    .where(
      `user_id = :userId AND type = 'studio_session_invite' AND payload->>'sessionId' = :sessionId`,
      { userId, sessionId },
    )
    .execute();
  return { success: true, updated: result.affected ?? 0 };
};

/**
 * Mark every unread friend-request notification read for one user. Called when
 * the friends list is fetched so the request has actually been seen.
 */
export const markFriendRequestNotificationsRead = async (
  userId: string,
): Promise<{ success: boolean; updated: number }> => {
  const result = await AppDataSource.createQueryBuilder()
    .update("notifications")
    .set({ isRead: true })
    .where(
      "user_id = :userId AND type = 'friend_request' AND is_read = false",
      { userId },
    )
    .execute();
  return { success: true, updated: result?.affected ?? 0 };
};

/**
 * Drop the friend-request notifications between two users once the request is
 * accepted, declined, cancelled, or the friendship is removed.
 */
export const clearFriendRequestNotifications = async (
  userId: string,
  otherUserId: string,
): Promise<{ success: boolean }> => {
  await AppDataSource.createQueryBuilder()
    .delete()
    .from("notifications")
    .where("type = 'friend_request'")
    .andWhere(
      "((user_id = :userId AND payload->>'fromUserId' = :otherUserId) OR (user_id = :otherUserId AND payload->>'fromUserId' = :userId))",
      { userId, otherUserId },
    )
    .execute();
  return { success: true };
};

/** Insert a notification row (used by socket + REST flows). */
export const persistNotification = async (input: {
  userId: string;
  type: string;
  title: string;
  body: string;
  payload?: unknown;
}): Promise<NotificationRow> => {
  const saved = await repo().notifications.save(
    repo().notifications.create({
      userId: input.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      payload: (input.payload ?? {}) as Record<string, unknown>,
      isRead: false,
    }),
  );
  return notificationToRow(saved);
};

/** Assert the authenticated actor owns the route-scoped userId (or is admin). */
export const assertOwnershipOrAdmin = (
  actor: AuthUser,
  routeUserId: string,
): void => {
  if (actor.role === "admin") return;
  if (String(actor.userId) !== routeUserId) {
    throw new AppError(403, "Access denied. Strategic breach detected.");
  }
};
