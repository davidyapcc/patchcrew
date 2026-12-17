/** Formats whole cents as a ringgit amount, e.g. 1999 -> "RM 19.99". */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}RM ${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
