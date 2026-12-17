/** Splits a total in cents into `people` parts. */
export function splitEvenly(totalCents: number, people: number): number[] {
  if (!Number.isInteger(people) || people < 1) {
    throw new RangeError("people must be a positive integer");
  }
  const share = Math.floor(totalCents / people);
  return Array.from({ length: people }, () => share);
}
