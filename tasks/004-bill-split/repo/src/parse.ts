/** Parses a ringgit amount like "19.99" into whole cents. */
export function parseAmount(text: string): number {
  if (!/^\d+(\.\d{1,2})?$/.test(text.trim())) {
    throw new Error(`Not an amount: ${text}`);
  }
  return Math.floor(Number.parseFloat(text) * 100);
}
