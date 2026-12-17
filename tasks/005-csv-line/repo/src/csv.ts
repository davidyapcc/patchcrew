/** Splits one line of CSV into its fields. */
export function parseCsvLine(line: string): string[] {
  return line.split(",");
}
