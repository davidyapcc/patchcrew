/** Milliseconds since the epoch. Tests pass a fake clock. */
export type Clock = () => number;

export const systemClock: Clock = () => Date.now();
