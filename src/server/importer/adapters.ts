import "server-only";
import type { Platform } from "@/lib/platforms";
import type { ImportStats, ScanResult } from "../db/schema";
import { commitBackup } from "./commit";
import { commitGeneric, scanGeneric } from "./generic-import";
import { scanBackup } from "./scan";

/** Everything after normalization (dedupe, insert, stats) is shared; an adapter only reads its format. */
export type ImportAdapter = {
  scan(userId: string, importId: string, filePath: string): Promise<ScanResult>;
  commit(userId: string, importId: string, filePath: string, selection: string[]): Promise<ImportStats>;
};

export const ADAPTERS: Record<Platform, ImportAdapter> = {
  snapchat: { scan: scanBackup, commit: commitBackup },
  generic: { scan: scanGeneric, commit: commitGeneric },
};
