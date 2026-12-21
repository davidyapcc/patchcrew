export type Level = "debug" | "info" | "warn" | "error";

/** Levels from least to most severe. */
export const LEVELS: readonly Level[] = ["debug", "info", "warn", "error"];

export function isLevel(value: string): value is Level {
  return (LEVELS as readonly string[]).includes(value);
}

/** Whether a line at `level` is at least as severe as `min`. */
export function atLeast(level: Level, min: Level): boolean {
  return LEVELS.indexOf(level) >= LEVELS.indexOf(min);
}
