/** Sentinel Select value for "no category" - the shared Select cannot hold
 *  a null-valued option, and 0 can never collide with a real category id.
 *  Shared by every form that lets a record stay uncategorized (the dedup
 *  rule: copy at two, extract at three). */
export const NO_CATEGORY = 0

/** Resolve a Select's numeric value to the category id it means (null when
 *  the sentinel is picked). */
export function resolveCategoryId(value: number): number | null {
  return value === NO_CATEGORY ? null : value
}

/** Reorder items that carry a category_id to the category list's display
 *  order: each item lands at its category's position in `categories` (the
 *  server's (display_order, name) order). Items whose category is absent
 *  from the list (archived, or a null item-category) keep their relative
 *  order after every matched item. Pure - returns a sorted copy, input
 *  untouched. Worked examples (executed by hand against this module
 *  before landing):
 *  - categories = [B(id 2), A(id 1)] (B moved above A); items
 *    [{category_id: 1, n: "A"}, {category_id: 2, n: "B"}]
 *      -> [B, A]: both items follow their category's new positions.
 *  - same categories; items [{category_id: 1, n: "A"},
 *    {category_id: 9, n: "archived C"}, {category_id: 2, n: "B"}]
 *      -> [B, A, C]: id 9 is missing from the active list, so C keeps its
 *         place relative to the other unmatched items, after all matched. */
export function sortByCategoryOrder<T extends { category_id: number | null }>(
  items: T[],
  categories: ReadonlyArray<{ id: number }>,
): T[] {
  const position = new Map(categories.map((category, index) => [category.id, index]))
  const posOf = (categoryId: number | null): number => {
    if (categoryId === null) return Number.POSITIVE_INFINITY
    const at = position.get(categoryId)
    return at === undefined ? Number.POSITIVE_INFINITY : at
  }
  return [...items].sort((a, b) => {
    const pa = posOf(a.category_id)
    const pb = posOf(b.category_id)
    // Both unmatched must compare equal (Infinity - Infinity is NaN), so
    // the stable sort keeps their input order.
    return pa === pb ? 0 : pa - pb
  })
}
