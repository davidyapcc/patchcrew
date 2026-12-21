/** Malaysian sales and service tax, in percent. */
export const SST_PERCENT = 6;

/** Tax on an amount in cents, in whole cents. */
export function taxCents(amountCents: number, percent: number = SST_PERCENT): number {
  return Math.round((amountCents * percent) / 100);
}
