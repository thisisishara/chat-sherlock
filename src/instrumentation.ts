export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { getEnv } = await import("./server/env");
  const { getPool } = await import("./server/db");
  const { syncManifest, ManifestMismatchError } = await import("./server/manifest");
  const { default: pkg } = await import("../package.json");

  try {
    const env = getEnv();
    await syncManifest(getPool(), {
      storageDir: env.LOCAL_STORAGE_DIR,
      appVersion: pkg.version,
      postgresImage: env.PG_IMAGE,
      embedDims: env.EMBED_DIMS,
    });
  } catch (err) {
    if (err instanceof ManifestMismatchError) throw err; // refuse to start on a version mismatch
    console.warn("[chat-sherlock] manifest not updated:", err instanceof Error ? err.message : err);
  }
}
