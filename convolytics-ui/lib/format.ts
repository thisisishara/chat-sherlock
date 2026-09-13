export function money(value: number): string {
  return `$${Number(value || 0).toFixed(6)}`;
}

export function tokens(value: number): string {
  return Number(value || 0).toLocaleString();
}

export function renderAnswer(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}: ${renderAnswer(item)}`)
      .join("\n");
  }
  return String(value);
}

export function isHealthy(success: number | boolean | undefined): boolean {
  return success === true || success === 1;
}

export function isRunning(status: string): boolean {
  return ["extracting", "deduplicating", "synthesizing", "indexing"].includes(status);
}

export function canResume(status: string): boolean {
  return ["paused", "failed", "halted"].includes(status);
}
