/** Compares two semantic versions such as "1.2.3" or "1.2.3-beta.1". Returns -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const [coreA, preA] = a.split("-");
  const [coreB, preB] = b.split("-");
  if (coreA !== coreB) return (coreA as string) < (coreB as string) ? -1 : 1;
  if (preA === preB) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  return preA < preB ? -1 : 1;
}

/** Returns the versions sorted oldest first, without changing the input. */
export function sortVersions(versions: readonly string[]): string[] {
  return [...versions].sort(compareVersions);
}
