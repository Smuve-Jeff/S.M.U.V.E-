import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Creates `stage_room_settings`, the durable host/lock/mute record for a live
 * stage room. One row per room code; the socket server restores it when the
 * first artist re-enters a room after a restart.
 *
 * The mute list is stored as TEXT JSON so both PostgreSQL and MySQL/Vitess
 * accept the same definition without a JSON-column mismatch.
 */
export class CreateStageRoomSettings1786243200020 implements MigrationInterface {
  name = "CreateStageRoomSettings1786243200020";

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isMysql = queryRunner.connection.options.type === "mysql";

    if (isMysql) {
      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS stage_room_settings (
          room_id VARCHAR(32) PRIMARY KEY,
          host_id VARCHAR(80) NOT NULL,
          locked BOOLEAN NOT NULL DEFAULT FALSE,
          muted_json TEXT NOT NULL,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      return;
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "stage_room_settings" (
        "room_id" VARCHAR(32) PRIMARY KEY,
        "host_id" VARCHAR(80) NOT NULL,
        "locked" BOOLEAN NOT NULL DEFAULT FALSE,
        "muted_json" TEXT NOT NULL DEFAULT '[]',
        "updated_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const isMysql = queryRunner.connection.options.type === "mysql";
    if (isMysql) {
      await queryRunner.query("DROP TABLE IF EXISTS stage_room_settings");
      return;
    }
    await queryRunner.query('DROP TABLE IF EXISTS "stage_room_settings"');
  }
}
