import { escapeCell } from "./escape.ts";

/** Renders rows as a Markdown table with padded, aligned columns. */
export function toMarkdownTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const head = headers.map(escapeCell);
  const body = rows.map((row) => headers.map((_, i) => escapeCell(row[i] ?? "")));
  const widths = head.map((cell, i) =>
    Math.max(3, cell.length, ...body.map((row) => (row[i] as string).length)),
  );
  const line = (cells: readonly string[]) =>
    `| ${cells.map((cell, i) => cell.padEnd(widths[i] as number)).join(" | ")} |`;
  const rule = `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`;
  return [line(head), rule, ...body.map(line)].join("\n");
}
