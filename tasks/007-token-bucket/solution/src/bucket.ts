/** A token bucket rate limiter: holds up to `capacity` tokens, refilled continuously. */
export class TokenBucket {
  readonly capacity: number;
  readonly refillPerSecond: number;
  #tokens: number;
  #last: number;
  #now: () => number;

  constructor(capacity: number, refillPerSecond: number, now: () => number = Date.now) {
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this.#now = now;
    this.#tokens = capacity;
    this.#last = now();
  }

  #refill(): void {
    const now = this.#now();
    const elapsedSeconds = (now - this.#last) / 1000;
    this.#tokens = Math.min(this.capacity, this.#tokens + elapsedSeconds * this.refillPerSecond);
    this.#last = now;
  }

  /** Takes `count` tokens if there are enough. */
  tryTake(count = 1): boolean {
    this.#refill();
    if (this.#tokens >= count) {
      this.#tokens -= count;
      return true;
    }
    return false;
  }

  /** Tokens available right now (may be fractional). */
  available(): number {
    this.#refill();
    return this.#tokens;
  }
}
