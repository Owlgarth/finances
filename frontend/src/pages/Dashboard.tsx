import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SlidersHorizontal } from 'lucide-react'
import AccountsWidget from '../components/dashboard/AccountsWidget'
import BalanceTrendWidget from '../components/dashboard/BalanceTrendWidget'
import BudgetWidget from '../components/dashboard/BudgetWidget'
import CashFlowWidget from '../components/dashboard/CashFlowWidget'
import CategoryWidget from '../components/dashboard/CategoryWidget'
import HomeSummary from '../components/dashboard/HomeSummary'
import MasonryGrid from '../components/dashboard/MasonryGrid'
import PinnedCategoriesWidget from '../components/dashboard/PinnedCategoriesWidget'
import UpcomingWidget from '../components/dashboard/UpcomingWidget'
import RecentActivityWidget from '../components/dashboard/RecentActivityWidget'
import SetupChecklist from '../components/dashboard/SetupChecklist'
import AttentionStrip from '../components/dashboard/AttentionStrip'
import CustomizeHomeSheet from '../components/dashboard/CustomizeHomeSheet'
import WidgetErrorBoundary from '../components/dashboard/WidgetErrorBoundary'
import PageHeader from '../components/layout/PageHeader'
import { iconButtonClass } from '../components/common/formStyles'
import { useWorkspaceSettings } from '../hooks/useWorkspaceSettings'
import { normalizeHomeLayout } from '../utils/pageDefaults'

// Widget per home section, looked up by member-expression (never a resolver
// call - react-hooks/static-components reads a capitalized call as creating
// a component during render). Order follows HOME_SECTIONS' default display
// order (utils/pageDefaults.ts; the backend's HomeSectionKey is the source
// of truth).
const SECTION_WIDGETS = {
  accounts: AccountsWidget,
  budget: BudgetWidget,
  upcoming: UpcomingWidget,
  recent: RecentActivityWidget,
  cashflow: CashFlowWidget,
  'balance-trend': BalanceTrendWidget,
  category: CategoryWidget,
  pinned: PinnedCategoriesWidget,
} as const

export default function Dashboard() {
  const { t } = useTranslation('dashboard')
  const [customizeOpen, setCustomizeOpen] = useState(false)
  const { data: settings } = useWorkspaceSettings()
  const layout = normalizeHomeLayout(settings?.home?.sections)

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl min-[108rem]:max-w-[90rem] mx-auto">
      <PageHeader
        title={t('title')}
        showAccountActions
        actions={
          <button
            type="button"
            onClick={() => setCustomizeOpen(true)}
            aria-label={t('customize.action')}
            className={iconButtonClass}
          >
            <SlidersHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        }
      />
      <SetupChecklist />
      <HomeSummary />
      <AttentionStrip />
      {/* Widget order is the user's saved home layout (the stored section
          list, merged with the defaults); a hidden section mounts nothing.
          The checklist and the attention strip above are attention rows,
          not sections - they stay for every layout. A stored 'full' width
          spans both grid columns from md up; 'half' (the built-in) and
          anything unrecognised take one column. */}
      <MasonryGrid
        items={layout.filter((section) => section.visible).map(({ key }) => {
          const Widget = SECTION_WIDGETS[key]
          return {
            key,
            full: settings?.home?.charts?.[key]?.width === 'full',
            // A throwing widget shows the slot's error state instead of
            // blanking the whole Home page.
            node: (
              <WidgetErrorBoundary>
                <Widget />
              </WidgetErrorBoundary>
            ),
          }
        })}
      />
      {customizeOpen && <CustomizeHomeSheet onClose={() => setCustomizeOpen(false)} />}
    </div>
  )
}
