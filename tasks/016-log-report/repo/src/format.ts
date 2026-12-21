import type { Report } from "./report.ts";

/** Plain-text rendering of a report, one line per entry, then the per-minute counts. */
export function formatReport(report: Report): string {
  const lines = report.entries.map(
    (e) => `${e.time.toISOString()} ${e.level.toUpperCase().padEnd(5)} ${e.message}`,
  );
  lines.push("");
  for (const [minute, count] of report.perMinute) lines.push(`${minute}  ${count}`);
  return lines.join("\n");
}
