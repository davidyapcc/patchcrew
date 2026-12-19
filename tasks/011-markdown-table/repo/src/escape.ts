/** Makes text safe inside a Markdown table cell. */
export function escapeCell(text: string): string {
  return text.replace("|", "\\|");
}
