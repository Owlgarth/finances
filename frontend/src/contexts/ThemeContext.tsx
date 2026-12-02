import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useQuery } from '@tanstack/react-query'
import { authApi } from '../api/client'
import { useAuth } from './AuthContext'
import type { UserPreferences } from '../types'
import { useMediaQuery } from '../hooks/useMediaQuery'

const THEME_STORAGE_KEY = 'owlgarth_theme'

/** The stored theme mode, exactly as the account preference holds it:
 *  'system' follows the device's prefers-color-scheme, 'light'/'dark' force
 *  one theme. */
export type ThemeMode = UserPreferences['theme']

interface ThemeContextType {
  theme: ThemeMode
  /** The theme actually painted: 'system' resolved against the device. */
  isDark: boolean
  /** Apply a mode locally; the caller persists it with its own PATCH. */
  setTheme: (theme: ThemeMode) => void
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined)

// Must match the theme-color metas in index.html (--color-background in both themes).
const THEME_COLOR = { light: '#FAFAFA', dark: '#0A0A0A' } as const

function applyDark(isDark: boolean) {
  document.documentElement.classList.toggle('dark', isDark)
  // Sync browser/PWA chrome with the *app* theme. The static meta in
  // index.html is light-only; writing it here makes browser/PWA chrome match
  // the app theme once the user toggles.
  const color = isDark ? THEME_COLOR.dark : THEME_COLOR.light
  document
    .querySelectorAll('meta[name="theme-color"]')
    .forEach((meta) => meta.setAttribute('content', color))
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth()
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)')

  // Initialize from the class the FOUC script (index.html) already set on <html>
  // before React rendered: the stored owlgarth_theme value ('dark' only) is the
  // pre-login fallback and the first-paint hint, so the first React paint
  // matches the DOM and a signed-out visitor keeps exactly that theme. The
  // saved preference below takes over once its query lands.
  const [theme, setThemeState] = useState<ThemeMode>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  )

  const isDark = theme === 'system' ? systemDark : theme === 'dark'

  // Single writer for the effective theme: the .dark class, the theme-color
  // metas and the first-paint hint move together, whatever the mode. The hint
  // stores the EFFECTIVE theme ('system' resolved), so the FOUC script -
  // which understands nothing but the literal 'dark' - can reproduce the
  // current look before React loads.
  useEffect(() => {
    applyDark(isDark)
    localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light')
  }, [isDark])

  const setTheme = useCallback(
    (mode: ThemeMode) => {
      const effective = mode === 'system' ? systemDark : mode === 'dark'
      // Applied synchronously so a click paints in the same frame; the
      // effect above re-applies idempotently after the commit.
      applyDark(effective)
      localStorage.setItem(THEME_STORAGE_KEY, effective ? 'dark' : 'light')
      setThemeState(mode)
    },
    [systemDark],
  )

  // Server preference wins once the query has data (the same ['user-preferences']
  // entry the Settings rows and LanguageContext read): the latch applies the
  // stored mode each time it CHANGES - an in-session save updates this entry,
  // so the page follows a Settings or account-menu switch without a reload -
  // and stays quiet while unchanged. Cleared on sign-out: the provider
  // outlives the session, so the next sign-in applies that user's saved mode
  // even when it equals the mode the previous session ended with. Signed-out
  // visitors never hit the query; the stored hint keeps applying.
  const { data: preferences } = useQuery<UserPreferences>({
    queryKey: ['user-preferences'],
    queryFn: () => authApi.getPreferences(),
    enabled: isAuthenticated,
    staleTime: 5 * 60 * 1000,
  })
  const appliedServerTheme = useRef<ThemeMode | null>(null)
  useEffect(() => {
    if (!isAuthenticated) {
      appliedServerTheme.current = null
      return
    }
    const serverTheme = preferences?.theme
    if (!serverTheme || appliedServerTheme.current === serverTheme) return
    appliedServerTheme.current = serverTheme
    // The microtask defers the state write out of the effect body (the
    // frozen set-state-in-effect baseline); setTheme's synchronous apply
    // still lands the theme in the same tick as the query data.
    void Promise.resolve().then(() => setTheme(serverTheme))
  }, [isAuthenticated, preferences?.theme, setTheme])

  const value = useMemo(() => ({ theme, isDark, setTheme }), [theme, isDark, setTheme])

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  const context = useContext(ThemeContext)
  if (!context) {
    throw new Error('useTheme must be used within ThemeProvider')
  }
  return context
}
