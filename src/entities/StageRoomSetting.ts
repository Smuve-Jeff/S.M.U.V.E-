import {
  Column,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * Durable settings for one live stage room.
 *
 * The host, the lock and the mute list used to live only in the socket
 * server's memory, so a restart handed the room to the next artist and opened
 * a locked door. This row keeps the room's rules across a process restart.
 * Audience marks are not stored: they belong to live sockets, not to a room.
 */
@Entity("stage_room_settings")
export class StageRoomSetting {
  @PrimaryColumn({ type: "varchar", length: 32, name: "room_id" })
  roomId: string;

  @Column({ type: "varchar", length: 80, name: "host_id" })
  hostId: string;

  @Column({ type: "boolean", default: false })
  locked: boolean;

  /** JSON string array of muted user ids. */
  @Column({ type: "text", name: "muted_json", default: "[]" })
  mutedJson: string;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt: Date;
}
