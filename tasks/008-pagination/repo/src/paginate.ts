export interface Page<T> {
  readonly items: T[];
  readonly page: number;
  readonly totalPages: number;
}

/** Returns one page of items. Pages are numbered from 1. */
export function paginate<T>(items: readonly T[], page: number, pageSize: number): Page<T> {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError("pageSize must be a positive integer");
  }
  const totalPages = Math.ceil(items.length / pageSize);
  const start = page * pageSize;
  return { items: items.slice(start, start + pageSize), page, totalPages };
}
