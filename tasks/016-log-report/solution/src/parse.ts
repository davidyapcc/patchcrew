import { isLevel, type Level } from "./levels.ts";

export interface Entry {
  readonly time: Date;
  readonly level: Level;
  readonly message: string;
}

/**
 * Parses one log line: an ISO timestamp, a level and the message, separated by spaces, for example
 * `2026-12-21T03:04:05.000Z WARN db timeout after 30s`. Returns undefined for a line that does
 * not match.
 */
export function parseLine(line: string): Entry | undefined {
  const match = /^(\S+) (\S+) (.+)$/.exec(line.trim());
  if (!match) return undefined;
  const [, stamp = "", rawLevel = "", message = ""] = match;
  const time = new Date(stamp);
  if (Number.isNaN(time.getTime())) return undefined;
  const level = rawLevel.toLowerCase();
  if (!isLevel(level)) return undefined;
  return { time, level, message };
}

export function parseLog(text: string): Entry[] {
  return text
    .split("\n")
    .map(parseLine)
    .filter((e): e is Entry => e !== undefined);
}
