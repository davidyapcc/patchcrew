export type Listener = (...args: unknown[]) => void;

export class Emitter {
  #listeners = new Map<string, Listener[]>();

  /** Adds a listener; returns a function that removes it. */
  on(event: string, listener: Listener): () => void {
    const list = this.#listeners.get(event) ?? [];
    list.push(listener);
    this.#listeners.set(event, list);
    return () => this.off(event, listener);
  }

  /** Adds a listener that is removed after it fires once. */
  once(event: string, listener: Listener): () => void {
    const wrapper: Listener = (...args) => {
      this.off(event, wrapper);
      listener(...args);
    };
    return this.on(event, wrapper);
  }

  off(event: string, listener: Listener): void {
    const list = this.#listeners.get(event);
    if (!list) return;
    const index = list.indexOf(listener);
    if (index !== -1) list.splice(index, 1);
  }

  /** Calls the event's listeners in order; returns how many were called. */
  emit(event: string, ...args: unknown[]): number {
    const list = this.#listeners.get(event);
    if (!list) return 0;
    for (const listener of list) listener(...args);
    return list.length;
  }
}
