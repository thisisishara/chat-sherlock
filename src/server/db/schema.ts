import { bigint, boolean, customType, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

// Mirrors drizzle/*.sql (the SQL files are the source of truth).

export const userRole = pgEnum("user_role", ["admin", "user"]);
export const approvalStatus = pgEnum("approval_status", ["pending", "approved", "denied"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  githubId: text("github_id").notNull().unique(),
  githubLogin: text("github_login").notNull(),
  name: text("name"),
  avatarUrl: text("avatar_url"),
  role: userRole("role").notNull().default("user"),
  approvalStatus: approvalStatus("approval_status").notNull().default("pending"),
  useSharedKeys: boolean("use_shared_keys").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
});

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const imports = pgTable("imports", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  source: text("source", { enum: ["upload", "inbox"] }).notNull(),
  platform: text("platform", { enum: ["snapchat", "generic"] }).notNull().default("snapchat"),
  filePath: text("file_path"),
  sizeBytes: bigint("size_bytes", { mode: "number" }),
  status: text("status", { enum: ["uploading", "uploaded", "scanning", "scanned", "importing", "completed", "failed"] }).notNull().default("uploaded"),
  scan: jsonb("scan").$type<ScanResult>(),
  selection: jsonb("selection").$type<string[]>(),
  progress: jsonb("progress").$type<Progress>(),
  stats: jsonb("stats").$type<ImportStats>(),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
});

export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  key: text("key").notNull(),
  displayName: text("display_name").notNull(),
  counterpartUsername: text("counterpart_username").notNull(),
  firstMessageAt: timestamp("first_message_at", { withTimezone: true }),
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
  messageCount: integer("message_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const messages = pgTable("messages", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
  sentAtMs: bigint("sent_at_ms", { mode: "number" }).notNull(),
  senderIsMe: boolean("sender_is_me").notNull(),
  senderUsername: text("sender_username").notNull(),
  kind: text("kind", { enum: ["text", "media", "voice", "sticker", "share", "status", "other"] }).notNull(),
  mediaType: text("media_type").notNull(),
  body: text("body"),
  isSaved: boolean("is_saved").notNull().default(false),
  contentHash: bytea("content_hash").notNull(),
  firstImportId: uuid("first_import_id").references(() => imports.id, { onDelete: "set null" }),
});

export const media = pgTable("media", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  sha256: text("sha256").notNull(),
  mime: text("mime").notNull(),
  ext: text("ext").notNull(),
  bytes: bigint("bytes", { mode: "number" }).notNull(),
  storagePath: text("storage_path").notNull(),
  originalName: text("original_name").notNull(),
  firstImportId: uuid("first_import_id").references(() => imports.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const messageMedia = pgTable(
  "message_media",
  {
    messageId: bigint("message_id", { mode: "number" }).notNull().references(() => messages.id, { onDelete: "cascade" }),
    snapMediaId: text("snap_media_id").notNull(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id").references(() => media.id, { onDelete: "set null" }),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.snapMediaId] })],
);

export const jobs = pgTable("jobs", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status", { enum: ["queued", "running", "done", "failed"] }).notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---- JSON shapes stored in jsonb columns ----
export type Progress = { phase: string; done: number; total: number; label?: string };

export type ScanConversation = {
  key: string;
  displayName: string;
  messages: number;
  firstAt: string | null;
  lastAt: string | null;
  mediaMessages: number;      // MEDIA / NOTE / STICKER messages
  linkedFiles: number;        // referenced media ids whose file is present in this backup
  newMessages: number;        // not yet in the database
  existingMessages: number;   // already in the database
  isGroup: boolean;           // group chats are skipped
};

export type ScanResult = {
  meUsername: string | null;
  chatMediaFiles: number;
  conversations: ScanConversation[];
};

export type ImportStats = {
  conversations: { key: string; newMessages: number; existingMessages: number; newMedia: number }[];
  backfilledMedia: number;
};
