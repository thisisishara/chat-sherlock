/**
 * Import platforms (client-safe metadata). Each one has an adapter in src/server/importer/adapters.ts.
 * To add a platform: add it here, write its adapter, and add it to the check in a new migration.
 */
export const PLATFORMS = {
  snapchat: { label: "Snapchat", extension: ".zip", accept: ".zip,application/zip", hint: "Your Snapchat “My Data” export (.zip, JSON format)." },
  generic: { label: "Generic JSON", extension: ".json", accept: ".json,application/json", hint: "Any chat converted to the chat-sherlock JSON format (.json)." },
} as const;

export type Platform = keyof typeof PLATFORMS;

export const PLATFORM_IDS = Object.keys(PLATFORMS) as Platform[];

export function isPlatform(v: unknown): v is Platform {
  return typeof v === "string" && Object.hasOwn(PLATFORMS, v);
}

/** The platform implied by a file name, or null. Used for the inbox folder, where there is no picker. */
export function platformForFile(name: string): Platform | null {
  const lower = name.toLowerCase();
  return PLATFORM_IDS.find((p) => lower.endsWith(PLATFORMS[p].extension)) ?? null;
}
