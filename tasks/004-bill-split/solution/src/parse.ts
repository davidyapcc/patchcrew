/** Parses a ringgit amount like "19.99" into whole cents. */
export function parseAmount(text: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) {
    throw new Error(`Not an amount: ${text}`);
  }
  const ringgit = Number(match[1]);
  const cents = Number((match[2] ?? "0").padEnd(2, "0"));
  return ringgit * 100 + cents;
}
