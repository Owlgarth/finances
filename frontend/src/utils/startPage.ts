import type { UserPreferences } from '../types'

/** The route each Start page preference lands on. 'home' is the app root
 *  (the Dashboard); the other paths must match the routes in App.tsx. */
export const START_PAGE_PATHS: Record<UserPreferences['start_page'], string> = {
  home: '/',
  activity: '/transactions',
  budget: '/budgets',
}
