import type { Stock } from "./stock.ts";

export interface OrderLine {
  readonly sku: string;
  readonly quantity: number;
}

/** Reserves stock for every line of an order, or throws and reserves nothing. */
export function placeOrder(stock: Stock, lines: readonly OrderLine[]): void {
  const done: OrderLine[] = [];
  try {
    for (const line of lines) {
      stock.reserve(line.sku, line.quantity);
      done.push(line);
    }
  } catch (error) {
    cancelOrder(stock, done);
    throw error;
  }
}

/** Gives the stock of a cancelled order back. */
export function cancelOrder(stock: Stock, lines: readonly OrderLine[]): void {
  for (const line of lines) {
    stock.release(line.sku, line.quantity);
  }
}
