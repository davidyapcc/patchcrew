/** Splits a total in cents into `people` parts. */
export function splitEvenly(totalCents: number, people: number): number[] {
  if (!Number.isInteger(people) || people < 1) {
    throw new RangeError("people must be a positive integer");
  }
  const share = Math.floor(totalCents / people);
  const leftover = totalCents - share * people;
  return Array.from({ length: people }, (_, i) => share + (i < leftover ? 1 : 0));
}
