import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Moon } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { authApi } from '../../api/client'
import { useAuth } from '../../contexts/AuthContext'
import { useTheme, type ThemeMode } from '../../contexts/ThemeContext'
import { getApiErrorMessage } from '../../utils/errors'
import Switch from '../common/Switch'

// The mode labels live in the settings catalog beside the Settings >
// Preferences theme row's own labels - one home, no drift. Module scope holds
// keys, never translated text; tSettings resolves them in the body.
const THEME_MODE_KEYS = {
  system: 'preferences.themeSystem',
  light: 'preferences.themeLight',
  dark: 'preferences.themeDark',
} as const

/** Dark-mode toggle row shared by the desktop UserMenu dropdown and the
 *  mobile More sheet (BottomNav). 44px minimum height per the touch-target
 *  rule; hover affordance for the desktop dropdown.
 *
 *  checked tracks the EFFECTIVE theme (system resolved), so in system mode
 *  the switch shows what is painted; flipping it writes the explicit mode -
 *  on = 'dark', off = 'light' ('system' itself is chosen in Settings >
 *  Preferences, never here). The local apply lands first, then - when
 *  authenticated - a PATCH persists it and invalidates ['user-preferences'];
 *  a failed PATCH only toasts, it does NOT revert the switch (a saved
 *  preference is a nicety; the session theme is the user's expressed intent,
 *  same semantics as the language picker). The muted slot shows the stored
 *  mode's name. */
export default function ThemeToggleRow() {
  const { t } = useTranslation('nav')
  const { t: tSettings } = useTranslation('settings')
  const { theme, isDark, setTheme } = useTheme()
  const { isAuthenticated } = useAuth()
  const queryClient = useQueryClient()

  const savePreference = useMutation({
    mutationFn: (mode: ThemeMode) => authApi.updatePreferences({ theme: mode }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-preferences'] })
    },
    onError: (error) => {
      // Deliberate: no revert of the optimistic switch (see docblock).
      toast.error(getApiErrorMessage(error, t('themeSaveFailed')))
    },
  })

  const handleToggle = (checked: boolean) => {
    const mode: ThemeMode = checked ? 'dark' : 'light'
    setTheme(mode)
    if (isAuthenticated) savePreference.mutate(mode)
  }

  // Resolved in the body: an aliased t() call inside JSX trips
  // i18next/no-literal-string (the rule recognizes only the bare t).
  const modeLabel = tSettings(THEME_MODE_KEYS[theme])

  return (
    <div className="flex items-center min-h-[44px] px-4 hover:bg-surface-hover transition-colors">
      {/* The label and the mode name never wrap: each text truncates on its own
          inner span, so the icon and the 36px switch keep their size in a narrow
          host and a long word ends in an ellipsis instead. */}
      <span className="flex min-w-0 flex-1 items-center gap-3 text-sm text-text">
        <Moon size={16} strokeWidth={1.5} className="shrink-0" />
        <span className="min-w-0 truncate">{t('darkMode')}</span>
      </span>
      <span className="shrink-0 max-w-[84px] truncate pr-3 text-xs text-text-muted">
        {modeLabel}
      </span>
      <span className="flex shrink-0">
        <Switch checked={isDark} onChange={handleToggle} aria-label={t('darkMode')} />
      </span>
    </div>
  )
}
