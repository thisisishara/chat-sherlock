import os from "node:os";
import path from "node:path";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./tests/support/db-url.ts";

const env = loadEnv("test", process.cwd(), "");

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "server-only": path.resolve(import.meta.dirname, "tests/support/server-only.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/support/global-setup.ts"],
    env: {
      ...env,
      DATABASE_URL: testDatabaseUrl(env.DATABASE_URL),
      // Never let tests see real secrets or reach a real provider.
      OPENAI_API_KEY: "sk-test-shared-key-not-real-0000",
      ANTHROPIC_API_KEY: "",
      APP_ENCRYPTION_KEY: "test-encryption-key",
      DEFAULT_LLM_PROVIDER: "openai",
      DEFAULT_LLM_MODEL: "test-llm",
      LOCAL_STORAGE_DIR: path.join(os.tmpdir(), "chat-sherlock-test-storage"),
    },
    fileParallelism: false, // one shared test database
  },
});
