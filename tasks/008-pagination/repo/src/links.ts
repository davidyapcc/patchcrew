export interface PageLinks {
  readonly prev: number | null;
  readonly next: number | null;
}

/** Previous and next page numbers for a pager, or null at either end. */
export function pageLinks(page: number, totalPages: number): PageLinks {
  return {
    prev: page > 1 ? page - 1 : null,
    next: page <= totalPages ? page + 1 : null,
  };
}
