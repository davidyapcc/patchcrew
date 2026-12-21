/** Units on hand and units reserved for open orders, per SKU. */
export class Stock {
  #onHand = new Map<string, number>();
  #reserved = new Map<string, number>();

  receive(sku: string, quantity: number): void {
    this.#onHand.set(sku, (this.#onHand.get(sku) ?? 0) + quantity);
  }

  /** Units that can still be promised to a new order. */
  available(sku: string): number {
    return (this.#onHand.get(sku) ?? 0) - (this.#reserved.get(sku) ?? 0);
  }

  reserved(sku: string): number {
    return this.#reserved.get(sku) ?? 0;
  }

  reserve(sku: string, quantity: number): void {
    if (quantity > (this.#onHand.get(sku) ?? 0)) {
      throw new OutOfStockError(sku, quantity);
    }
    this.#reserved.set(sku, this.reserved(sku) + quantity);
  }

  release(sku: string, quantity: number): void {
    this.#reserved.set(sku, Math.max(0, this.reserved(sku) - quantity));
  }
}

export class OutOfStockError extends Error {
  constructor(sku: string, quantity: number) {
    super(`Not enough ${sku} for ${quantity}`);
    this.name = "OutOfStockError";
  }
}
