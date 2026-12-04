// Where the app lands after the current workspace changes (a switch, or a
// create/delete that moves it): a page about one record belongs to the
// workspace that holds the record, so the record's list is the page that
// still exists after the move; a list page keeps its tab but drops the
// filters that name records (they named the previous workspace's records);
// everything else (Home, create forms, settings) exists in every workspace
// and stays.

interface UrlLocation {
  pathname: string
  search: string
}

/** Record-page shapes mapped to the list that owns them. A "new" path is a
 *  create form - about the workspace, not one record - so it is excluded
 *  where such a route exists. */
const RECORD_LIST_PATTERNS: Array<[RegExp, string]> = [
  [/^\/budgets\/[^/]+\/(?:periods|settings)$/, '/budgets'],
  [/^\/budgets\/(?!new$)[^/]+$/, '/budgets'],
  [/^\/accounts\/[^/]+$/, '/accounts'],
  [/^\/transactions\/[^/]+$/, '/transactions'],
  [/^\/planned\/rules\/(?!new$)[^/]+$/, '/planned'],
  [/^\/planned\/[^/]+\/pay$/, '/planned'],
  [/^\/planned\/(?!new$)[^/]+$/, '/planned'],
  [/^\/transfers\/[^/]+$/, '/transfers'],
  [/^\/receipts\/[^/]+$/, '/receipts'],
]

/** List pages: their filters naming records are dropped on a landing, every
 *  other param is kept as-is. */
const LIST_PATHS = new Set([
  '/transactions',
  '/planned',
  '/transfers',
  '/budgets',
  '/accounts',
  '/receipts',
])

/** Params whose value points at a record of the workspace being left. */
const RECORD_FILTER_PARAMS = ['budget', 'account', 'category', 'period']

/** The address to land on when the current workspace changes. Pure: no React
 *  and no router - callers pass the location being left and navigate to the
 *  returned string themselves (event handlers and mutation callbacks only;
 *  effects never write the URL). */
export function landingPathAfterSwitch(location: UrlLocation): string {
  const { pathname, search } = location
  for (const [pattern, listPath] of RECORD_LIST_PATTERNS) {
    if (pattern.test(pathname)) return listPath
  }
  if (!LIST_PATHS.has(pathname)) return pathname + search
  const params = new URLSearchParams(search)
  const before = params.toString()
  for (const key of RECORD_FILTER_PARAMS) params.delete(key)
  const after = params.toString()
  if (before === after) return pathname + search
  return pathname + (after ? `?${after}` : '')
}
