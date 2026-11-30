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
