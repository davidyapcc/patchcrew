export type Discount =
  | { readonly kind: "percent"; readonly value: number }
  | { readonly kind: "fixed"; readonly cents: number };

export const CODES: Readonly<Record<string, Discount>> = {
  SAVE10: { kind: "percent", value: 10 },
  FIVEOFF: { kind: "fixed", cents: 500 },
};

/** The amount after applying a discount code, in cents. */
export function applyDiscount(subtotalCents: number, code?: string): number {
  if (!code) return subtotalCents;
  const discount = CODES[code];
  if (!discount) throw new Error(`Unknown discount code: ${code}`);
  if (discount.kind === "percent") {
    return subtotalCents - Math.round((subtotalCents * discount.value) / 100);
  }
  return Math.max(0, subtotalCents - discount.cents);
}
