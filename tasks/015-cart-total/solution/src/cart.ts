import { applyDiscount } from "./discount.ts";
import { taxCents } from "./tax.ts";

export interface Line {
  readonly priceCents: number;
  readonly quantity: number;
}

/** What the customer pays, in cents: items, less any discount, plus tax. */
export function cartTotal(lines: readonly Line[], code?: string): number {
  const subtotal = lines.reduce((sum, line) => sum + line.priceCents * line.quantity, 0);
  const discounted = applyDiscount(subtotal, code);
  return discounted + taxCents(discounted);
}
