import type { QueryRunner } from "typeorm";
import { CreateUsersAndProducts1786243200000 } from "./1786243200000-CreateUsersAndProducts";
import { CreateSocialTables1786243200001 } from "./1786243200001-CreateSocialTables";
import { CreateGameInvites1786243200002 } from "./1786243200002-CreateGameInvites";
import { CreateLiveStreams1786243200003 } from "./1786243200003-CreateLiveStreams";
import { CreateUserBlocks1786243200004 } from "./1786243200004-CreateUserBlocks";
import { CreateChallengeDedupeIndex1786243200005 } from "./1786243200005-CreateChallengeDedupeIndex";
import { CreateRoomMessages1786243200006 } from "./1786243200006-CreateRoomMessages";
import { CreateAccountTokens1786243200007 } from "./1786243200007-CreateAccountTokens";
import { AddUserSessionAndVerificationColumns1786243200008 } from "./1786243200008-AddUserSessionAndVerificationColumns";
import { CreateStreamingAccounts1786243200012 } from "./1786243200012-CreateStreamingAccounts";
import { CreateStreamingDestinations1786243200013 } from "./1786243200013-CreateStreamingDestinations";
import { CreateBroadcastSessions1786243200014 } from "./1786243200014-CreateBroadcastSessions";
import { CreateLiveStreamViewerJoins1786243200015 } from "./1786243200015-CreateLiveStreamViewerJoins";
import { CreateLiveStreamDestinations1786243200016 } from "./1786243200016-CreateLiveStreamDestinations";
import { AddStreamingDestinationLabel1786243200017 } from "./1786243200017-AddStreamingDestinationLabel";
import { AddStreamingAccountPageColumns1786243200018 } from "./1786243200018-AddStreamingAccountPageColumns";
import { AddStreamingDestinationVerification1786243200019 } from "./1786243200019-AddStreamingDestinationVerification";
import { CreateStageRoomSettings1786243200020 } from "./1786243200020-CreateStageRoomSettings";

/**
 * Metadata per migration drives dialect assertions:
 *  - `hasSerialColumn`: migration creates a table with an auto-increment
 *    PK (SERIAL on PG, AUTO_INCREMENT on MySQL/Vitess).
 *  - `hasJson`: migration creates a JSON column (jsonb on PG, json on MySQL).
 * Index-only migrations (e.g. the challenge-dedupe guard) have neither.
 */
interface MigrationEntry {
  migration: { name: string; up: (q: QueryRunner) => Promise<void>; down: (q: QueryRunner) => Promise<void> };
  hasSerialColumn: boolean;
  hasJson: boolean;
}

const migrations: MigrationEntry[] = [
  { migration: new CreateUsersAndProducts1786243200000(), hasSerialColumn: true, hasJson: false },
  { migration: new CreateSocialTables1786243200001(), hasSerialColumn: true, hasJson: true },
  { migration: new CreateGameInvites1786243200002(), hasSerialColumn: true, hasJson: true },
  { migration: new CreateLiveStreams1786243200003(), hasSerialColumn: true, hasJson: true },
  { migration: new CreateUserBlocks1786243200004(), hasSerialColumn: false, hasJson: false },
  { migration: new CreateChallengeDedupeIndex1786243200005(), hasSerialColumn: false, hasJson: false },
  { migration: new CreateRoomMessages1786243200006(), hasSerialColumn: true, hasJson: false },
  { migration: new CreateAccountTokens1786243200007(), hasSerialColumn: true, hasJson: false },
  { migration: new AddUserSessionAndVerificationColumns1786243200008(), hasSerialColumn: false, hasJson: false },
  { migration: new CreateStreamingAccounts1786243200012(), hasSerialColumn: true, hasJson: false },
  { migration: new CreateStreamingDestinations1786243200013(), hasSerialColumn: true, hasJson: false },
  { migration: new CreateBroadcastSessions1786243200014(), hasSerialColumn: true, hasJson: false },
  { migration: new CreateLiveStreamViewerJoins1786243200015(), hasSerialColumn: true, hasJson: false },
  { migration: new CreateLiveStreamDestinations1786243200016(), hasSerialColumn: true, hasJson: false },
  { migration: new AddStreamingDestinationLabel1786243200017(), hasSerialColumn: false, hasJson: false },
  { migration: new AddStreamingAccountPageColumns1786243200018(), hasSerialColumn: false, hasJson: false },
  { migration: new AddStreamingDestinationVerification1786243200019(), hasSerialColumn: false, hasJson: false },
  { migration: new CreateStageRoomSettings1786243200020(), hasSerialColumn: false, hasJson: false },
];

const migrationNames = [
  "CreateUsersAndProducts1786243200000",
  "CreateSocialTables1786243200001",
  "CreateGameInvites1786243200002",
  "CreateLiveStreams1786243200003",
  "CreateUserBlocks1786243200004",
  "CreateChallengeDedupeIndex1786243200005",
  "CreateRoomMessages1786243200006",
  "CreateAccountTokens1786243200007",
  "AddUserSessionAndVerificationColumns1786243200008",
  "CreateStreamingAccounts1786243200012",
  "CreateStreamingDestinations1786243200013",
  "CreateBroadcastSessions1786243200014",
  "CreateLiveStreamViewerJoins1786243200015",
  "CreateLiveStreamDestinations1786243200016",
  "AddStreamingDestinationLabel1786243200017",
  "AddStreamingAccountPageColumns1786243200018",
  "AddStreamingDestinationVerification1786243200019",
  "CreateStageRoomSettings1786243200020",
];

/** Stand-in QueryRunner that records every statement it is asked to run. */
function makeRunner(type: "postgres" | "mysql"): { queries: string[]; runner: QueryRunner } {
  const queries: string[] = [];
  const runner: QueryRunner = {
    connection: { options: { type } },
    query: async (sql: string): Promise<unknown> => {
      queries.push(sql);
      return undefined;
    },
  } as unknown as QueryRunner;
  return { queries, runner };
}

/** Run a migration's `up` and return the concatenated SQL it emitted. */
async function runUp(
  migration: { up: (q: QueryRunner) => Promise<void> },
  type: "postgres" | "mysql",
): Promise<string> {
  const { queries, runner } = makeRunner(type);
  await migration.up(runner);
  return queries.join("\n");
}

/** Collapse whitespace so multi-line template DDL matches single-line strings. */
const normalizeSql = (sql: string): string => sql.replace(/\s+/g, " ").trim();

describe("database migrations (dialect-aware)", () => {
  it("are uniquely named", () => {
    const names = migrations.map((m) => m.migration.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(migrationNames);
  });

  it("produces PostgreSQL DDL on the postgres branch", async () => {
    for (const entry of migrations) {
      const { queries, runner } = makeRunner("postgres");
      await entry.migration.up(runner);
      const sql = queries.join("\n");
      expect(sql).toContain('"'); // PG quoted identifiers
      expect(sql).not.toContain("AUTO_INCREMENT");
      if (entry.hasSerialColumn) expect(sql).toContain("SERIAL"); // PG auto-increment
      if (entry.hasJson) expect(sql).toContain("jsonb"); // PG JSON columns
    }
  });

  it("produces MySQL/Vitess DDL on the mysql branch", async () => {
    for (const entry of migrations) {
      const { queries, runner } = makeRunner("mysql");
      await entry.migration.up(runner);
      const sql = queries.join("\n");
      expect(sql).not.toContain("jsonb");
      expect(sql).not.toContain("SERIAL");
      expect(sql).not.toContain('"'); // Vitess: bare identifiers
      expect(sql).not.toContain("DESC"); // Vitess: no descending indexes
      expect(sql).not.toMatch(/FOREIGN KEY/i); // Vitess: no FK constraints
      if (entry.hasSerialColumn) expect(sql).toContain("AUTO_INCREMENT");
      if (entry.hasJson) expect(sql).toContain("json"); // MySQL JSON columns
    }
  });

  it("runs idempotent down migrations for both dialects", async () => {
    for (const entry of [...migrations].reverse()) {
      for (const type of ["postgres", "mysql"] as const) {
        const { runner } = makeRunner(type);
        await expect(entry.migration.down(runner)).resolves.toBeUndefined();
      }
    }
  });

  it("emits the exact critical DDL fragments for the new migrations", async () => {
    // 0004 — user_blocks: composite PK + reverse-direction index.
    const pg4 = normalizeSql(await runUp(new CreateUserBlocks1786243200004(), "postgres"));
    expect(pg4).toContain('PRIMARY KEY ("user_id", "blocked_user_id")');
    expect(pg4).toContain(
      'CREATE INDEX IF NOT EXISTS "user_blocks_blocked_idx" ON "user_blocks" ("blocked_user_id")',
    );
    const my4 = normalizeSql(await runUp(new CreateUserBlocks1786243200004(), "mysql"));
    expect(my4).toContain("PRIMARY KEY (user_id, blocked_user_id)");
    expect(my4).toContain(
      "CREATE INDEX IF NOT EXISTS user_blocks_blocked_idx ON user_blocks (blocked_user_id)",
    );

    // 0005 — challenge dedupe: the PG partial index MUST stay scoped to
    // pending rows (a global unique index would wrongly block re-issuing a
    // resolved challenge); the MySQL branch must use the NULL-able
    // generated-column trick (no partial-index support).
    const pg5 = normalizeSql(await runUp(new CreateChallengeDedupeIndex1786243200005(), "postgres"));
    expect(pg5).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_game_challenges_pending"',
    );
    expect(pg5).toContain('WHERE "status" = \'pending\'');
    const my5 = normalizeSql(await runUp(new CreateChallengeDedupeIndex1786243200005(), "mysql"));
    expect(my5).toContain("GENERATED ALWAYS AS");
    expect(my5).toContain("CASE WHEN status = 'pending'");
    expect(my5).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS uq_game_challenges_pending ON game_challenges (pending_key)",
    );

    // 0006 — room_messages: history lookup index (room_id, created_at).
    const pg6 = normalizeSql(await runUp(new CreateRoomMessages1786243200006(), "postgres"));
    expect(pg6).toContain('"id" SERIAL PRIMARY KEY');
    expect(pg6).toContain('ON "room_messages" ("room_id", "created_at")');
    const my6 = normalizeSql(await runUp(new CreateRoomMessages1786243200006(), "mysql"));
    expect(my6).toContain("id int AUTO_INCREMENT PRIMARY KEY");
    expect(my6).toContain("ON room_messages (room_id, created_at)");

    // 0007 — account_tokens: ONE live grant per (account, purpose) is the
    // invariant, so the unique index has to be exactly that pair — a unique
    // index on tokenHash alone would reject a 6-digit code colliding with
    // another account's, and dropping uniqueness would allow replayable
    // duplicates. tokenHash stays separately indexed for the unauthenticated
    // reset lookup.
    const pg7 = normalizeSql(await runUp(new CreateAccountTokens1786243200007(), "postgres"));
    expect(pg7).toContain('"id" SERIAL PRIMARY KEY');
    expect(pg7).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_account_tokens_user_purpose" ON "account_tokens" ("userId", "purpose")',
    );
    expect(pg7).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_account_tokens_hash" ON "account_tokens" ("tokenHash")',
    );
    const my7 = normalizeSql(await runUp(new CreateAccountTokens1786243200007(), "mysql"));
    expect(my7).toContain("id int AUTO_INCREMENT PRIMARY KEY");
    expect(my7).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS uq_account_tokens_user_purpose ON account_tokens (userId, purpose)",
    );
    expect(my7).toContain(
      "CREATE INDEX IF NOT EXISTS idx_account_tokens_hash ON account_tokens (tokenHash)",
    );

    // 0008 — the revocation/verification columns must be added NOT NULL with a
    // default so the ALTER succeeds on a populated users table, and the PG
    // branch stays re-runnable (IF NOT EXISTS) after a partially applied run.
    const pg8 = normalizeSql(await runUp(new AddUserSessionAndVerificationColumns1786243200008(), "postgres"));
    expect(pg8).toContain(
      'ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "tokenVersion" integer NOT NULL DEFAULT 0',
    );
    expect(pg8).toContain(
      'ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "emailVerified" boolean NOT NULL DEFAULT false',
    );
    const my8 = normalizeSql(await runUp(new AddUserSessionAndVerificationColumns1786243200008(), "mysql"));
    expect(my8).toContain("ALTER TABLE users ADD COLUMN tokenVersion int NOT NULL DEFAULT 0");
    expect(my8).toContain(
      "ALTER TABLE users ADD COLUMN emailVerified boolean NOT NULL DEFAULT false",
    );

    // 0012 — streaming_accounts holds the OAuth grants the broadcast path needs.
    // The unique (userId, platform) index is the invariant: it is what lets a
    // reconnect replace a grant instead of piling up dead tokens. Tokens are
    // nullable where the providers allow it (no refresh token, no expiry).
    const pg12 = normalizeSql(await runUp(new CreateStreamingAccounts1786243200012(), "postgres"));
    expect(pg12).toContain('CREATE TABLE IF NOT EXISTS "streaming_accounts"');
    expect(pg12).toContain('"id" SERIAL PRIMARY KEY');
    expect(pg12).toContain('"refreshToken" text');
    expect(pg12).toContain('"expiresAt" TIMESTAMP');
    expect(pg12).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_streaming_accounts_user_platform" ON "streaming_accounts" ("userId", "platform")',
    );
    expect(pg12).toContain('REFERENCES "users"("id") ON DELETE CASCADE');
    const my12 = normalizeSql(await runUp(new CreateStreamingAccounts1786243200012(), "mysql"));
    expect(my12).toContain("CREATE TABLE IF NOT EXISTS streaming_accounts");
    expect(my12).toContain("id int AUTO_INCREMENT PRIMARY KEY");
    expect(my12).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS uq_streaming_accounts_user_platform ON streaming_accounts (userId, platform)",
    );

    // 0018 — Facebook live ingest keeps the chosen Page and its own token.
    const pg18 = normalizeSql(
      await runUp(new AddStreamingAccountPageColumns1786243200018(), "postgres"),
    );
    expect(pg18).toContain(
      'ALTER TABLE "streaming_accounts" ADD COLUMN IF NOT EXISTS "pageId" character varying(64)',
    );
    expect(pg18).toContain(
      'ALTER TABLE "streaming_accounts" ADD COLUMN IF NOT EXISTS "pageToken" text',
    );
    const my18 = normalizeSql(
      await runUp(new AddStreamingAccountPageColumns1786243200018(), "mysql"),
    );
    expect(my18).toContain(
      "ALTER TABLE streaming_accounts ADD COLUMN IF NOT EXISTS pageId varchar(64) NULL",
    );
    expect(my18).toContain(
      "ALTER TABLE streaming_accounts ADD COLUMN IF NOT EXISTS pageToken text NULL",
    );

    // 0019 — durable destination verification: nullable columns keep older
    // rows honestly unverified, and both dialects must be re-runnable.
    const pg19 = normalizeSql(
      await runUp(new AddStreamingDestinationVerification1786243200019(), "postgres"),
    );
    expect(pg19).toContain(
      'ALTER TABLE "streaming_destinations" ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP',
    );
    expect(pg19).toContain(
      'ADD COLUMN IF NOT EXISTS "verifiedFingerprint" character varying(64)',
    );
    const my19 = normalizeSql(
      await runUp(new AddStreamingDestinationVerification1786243200019(), "mysql"),
    );
    expect(my19).toContain(
      "ALTER TABLE streaming_destinations ADD COLUMN IF NOT EXISTS verifiedAt TIMESTAMP NULL",
    );
    expect(my19).toContain(
      "ALTER TABLE streaming_destinations ADD COLUMN IF NOT EXISTS verifiedFingerprint varchar(64) NULL",
    );

    // 0013 — streaming_destinations is the manual RTMP destination Kick needs.
    const pg13 = normalizeSql(await runUp(new CreateStreamingDestinations1786243200013(), "postgres"));
    expect(pg13).toContain('CREATE TABLE IF NOT EXISTS "streaming_destinations"');
    expect(pg13).toContain('"id" SERIAL PRIMARY KEY');
    expect(pg13).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_streaming_destinations_user_platform" ON "streaming_destinations" ("userId", "platform")',
    );
    const my13 = normalizeSql(await runUp(new CreateStreamingDestinations1786243200013(), "mysql"));
    expect(my13).toContain("CREATE TABLE IF NOT EXISTS streaming_destinations");
    expect(my13).toContain("id int AUTO_INCREMENT PRIMARY KEY");
    expect(my13).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS uq_streaming_destinations_user_platform ON streaming_destinations (userId, platform)",
    );

    // 0015 — live_stream_viewer_joins: the durable per-stream idempotence
    // record. The unique (stream_id, viewer_key) index is the invariant that
    // makes a later refresh resolve to the same join; the PG cascade FK keeps
    // the table from outliving its stream.
    const pg15 = normalizeSql(
      await runUp(new CreateLiveStreamViewerJoins1786243200015(), "postgres"),
    );
    expect(pg15).toContain(
      'CREATE TABLE IF NOT EXISTS "live_stream_viewer_joins"',
    );
    expect(pg15).toContain('"stream_id" INTEGER NOT NULL');
    expect(pg15).toContain('"viewer_key" VARCHAR(255) NOT NULL');
    expect(pg15).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_live_stream_viewer_join" ON "live_stream_viewer_joins" ("stream_id", "viewer_key")',
    );
    expect(pg15).toContain(
      'REFERENCES "live_streams"("id") ON DELETE CASCADE',
    );
    const my15 = normalizeSql(
      await runUp(new CreateLiveStreamViewerJoins1786243200015(), "mysql"),
    );
    expect(my15).toContain(
      "CREATE TABLE IF NOT EXISTS live_stream_viewer_joins",
    );
    expect(my15).toContain("stream_id INTEGER NOT NULL");
    expect(my15).toContain("viewer_key VARCHAR(255) NOT NULL");
    expect(my15).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS uq_live_stream_viewer_join ON live_stream_viewer_joins (stream_id, viewer_key)",
    );
  });
});
