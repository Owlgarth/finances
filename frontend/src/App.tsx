import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { AuthProvider } from './contexts/AuthContext'
import { LanguageProvider } from './i18n/LanguageContext'
import { ThemeProvider } from './contexts/ThemeContext'
import { WorkspaceProvider } from './contexts/WorkspaceContext'
import { UserPreferencesProvider, useUserPreferences } from './contexts/UserPreferencesContext'
import ProtectedRoute from './components/ProtectedRoute'
import MainLayout from './components/layout/MainLayout'
import Dashboard from './pages/Dashboard'
import AccountsPage from './pages/AccountsPage'
import AccountPage from './pages/AccountPage'
import AccountFormPage from './pages/AccountFormPage'
import BookmarksPage from './pages/BookmarksPage'
import NotificationsPage from './pages/NotificationsPage'
import BudgetsPage from './pages/BudgetsPage'
import NewBudgetPage from './pages/NewBudgetPage'
import BudgetDetailPage from './pages/BudgetDetailPage'
import BudgetPeriodsPage from './pages/BudgetPeriodsPage'
import BudgetSettingsPage from './pages/BudgetSettingsPage'
import Transactions from './pages/Transactions'
import TransactionRecordPage from './pages/TransactionRecordPage'
import Planned from './pages/Planned'
import PlannedRecordPage from './pages/PlannedRecordPage'
import RecurringRulePage from './pages/RecurringRulePage'
import CalendarPage from './pages/CalendarPage'
import TransfersPage from './pages/TransfersPage'
import TransferRecordPage from './pages/TransferRecordPage'
import NewTransactionPage from './pages/NewTransactionPage'
import NewPlannedPage from './pages/NewPlannedPage'
import PayPlannedPage from './pages/PayPlannedPage'
import ReceiptPage from './pages/ReceiptPage'
import ReceiptsPage from './pages/ReceiptsPage'
import ProfilePage from './pages/ProfilePage'
import Login from './pages/Login'
import Register from './pages/Register'
import ForgotPasswordPage from './pages/ForgotPasswordPage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import AcceptInvitationPage from './pages/AcceptInvitationPage'
import WorkspacePage from './pages/WorkspacePage'
import PrivacyPolicyPage from './pages/PrivacyPolicyPage'
import TermsPage from './pages/TermsPage'
import ReConsentPage from './pages/ReConsentPage'
import VerifyEmailPage from './pages/VerifyEmailPage'
import ConfirmEmailChangePage from './pages/ConfirmEmailChangePage'
import NotFoundPage from './pages/NotFoundPage'
import { useBreakpoint } from './hooks/useBreakpoint'
import { START_PAGE_PATHS } from './utils/startPage'

/** The record route's host follows the tier: at 1024+ the list page hosts
 *  the record in its side panel (it reads :id itself, so both routes
 *  render <Transactions />), below 1024 the record is a full page. */
function TransactionRecordRoute() {
  const { isDesktop } = useBreakpoint()
  return isDesktop ? <Transactions /> : <TransactionRecordPage />
}

/** Same tier split for transfers: at 1024+ the transfers list hosts the
 *  record in its side panel, below 1024 the record is a full page. */
function TransferRecordRoute() {
  const { isDesktop } = useBreakpoint()
  return isDesktop ? <TransfersPage /> : <TransferRecordPage />
}

/** The planned item's record follows the tier like the transaction record:
 *  at 1024+ the list page hosts the record in its side panel (it reads the
 *  path itself, so the list route and the record route both render
 *  <Planned />), below 1024 the record is a full page. */
function PlannedRecordRoute() {
  const { isDesktop } = useBreakpoint()
  return isDesktop ? <Planned /> : <PlannedRecordPage />
}

/** The same tier split for "Paid differently": at 1024+ the list page hosts
 *  the pay form in its side panel, below 1024 it is a full page. */
function PlannedPayRoute() {
  const { isDesktop } = useBreakpoint()
  return isDesktop ? <Planned /> : <PayPlannedPage />
}

/** The same tier split for the planned create form: at 1024+ the list page
 *  hosts the form in its side panel (the list reads the path itself, so the
 *  create route renders <Planned /> there too), below 1024 the form is a
 *  full page. */
function PlannedNewRoute() {
  const { isDesktop } = useBreakpoint()
  return isDesktop ? <Planned /> : <NewPlannedPage />
}

/** The recurring rule form's host follows the tier: at 1024+ the Planned
 *  list hosts the form in its side panel (it reads the rule routes itself,
 *  so every route using this wrapper renders <Planned /> there), below
 *  1024 the form is a full page. */
function RecurringRuleRoute() {
  const { isDesktop } = useBreakpoint()
  return isDesktop ? <Planned /> : <RecurringRulePage />
}

/** The receipt's host follows the tier: at 1024+ the receipts page shows the
 *  receipt in three panes (it reads :id itself, so both receipt routes
 *  render <ReceiptsPage />), below 1024 the receipt is a full page. */
function ReceiptRecordRoute() {
  const { isDesktop } = useBreakpoint()
  return isDesktop ? <ReceiptsPage /> : <ReceiptPage />
}

/** The account form's host follows the tier: at 1024+ the accounts list
 *  hosts the form in its side panel (it reads the form routes itself, so
 *  both form routes render <AccountsPage /> there), below 1024 the form
 *  is a full page. */
function AccountFormRoute() {
  const { isDesktop } = useBreakpoint()
  return isDesktop ? <AccountsPage /> : <AccountFormPage />
}

/** The Start page preference decides where the app lands when it opens at
 *  `/` - but only on the session's initial history entry (location.key
 *  'default'): the Home link and `/` reached by later navigation must show
 *  Home. Nothing renders while the preferences query loads - painting Home
 *  first would flash the wrong landing before the replace. When the query
 *  settles without data (the request failed, so no answer is coming), the
 *  route falls back to Home as well: a blank content area would strand the
 *  session, and a later successful load applies the stored start page. */
function StartPageRoute() {
  const location = useLocation()
  const { preferences, isLoading } = useUserPreferences()
  if (location.key !== 'default') return <Dashboard />
  if (isLoading) return null
  if (!preferences) return <Dashboard />
  if (preferences.start_page !== 'home') {
    return <Navigate to={START_PAGE_PATHS[preferences.start_page]} replace />
  }
  return <Dashboard />
}

function AppContent() {
  return (
    <MainLayout>
      <Routes>
        <Route path="/" element={<StartPageRoute />} />
        <Route path="/accounts" element={<AccountsPage />} />
        <Route path="/accounts/new" element={<AccountFormRoute />} />
        <Route path="/accounts/:id" element={<AccountPage />} />
        <Route path="/accounts/:id/edit" element={<AccountFormRoute />} />
        <Route path="/budgets" element={<BudgetsPage />} />
        <Route path="/budgets/new" element={<NewBudgetPage />} />
        <Route path="/budgets/:id" element={<BudgetDetailPage />} />
        <Route path="/budgets/:id/periods" element={<BudgetPeriodsPage />} />
        <Route path="/budgets/:id/settings" element={<BudgetSettingsPage />} />
        <Route path="/transactions" element={<Transactions />} />
        <Route path="/transactions/:id" element={<TransactionRecordRoute />} />
        <Route path="/planned" element={<Planned />} />
        <Route path="/planned/:id" element={<PlannedRecordRoute />} />
        <Route path="/planned/:id/pay" element={<PlannedPayRoute />} />
        <Route path="/planned/rules/new" element={<RecurringRuleRoute />} />
        <Route path="/planned/rules/:id" element={<RecurringRuleRoute />} />
        <Route path="/planned/new" element={<PlannedNewRoute />} />
        <Route path="/transfers" element={<TransfersPage />} />
        <Route path="/transfers/:id" element={<TransferRecordRoute />} />
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/new" element={<NewTransactionPage />} />
        <Route path="/receipts" element={<ReceiptsPage />} />
        <Route path="/receipts/:id" element={<ReceiptRecordRoute />} />
        {/* The workspace's members are a section of the workspace page; the
            old members route redirects there. Replace, not push - the old
            address must not survive in history. */}
        <Route path="/workspace" element={<WorkspacePage />} />
        <Route path="/members" element={<Navigate to="/workspace?section=members" replace />} />
        <Route path="/bookmarks" element={<BookmarksPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/settings" element={<ProfilePage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </MainLayout>
  )
}

function ProtectedApp() {
  return (
    <ProtectedRoute>
      <WorkspaceProvider>
        <AppContent />
      </WorkspaceProvider>
    </ProtectedRoute>
  )
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <LanguageProvider>
          <ThemeProvider>
            {/* Above the route split, beside the other account-wide
                providers: the sign-in page's landing guard reads the stored
                start page from here. Signed-out the query stays disabled and
                the effects apply only the defaults, which match the
                stylesheet's. */}
            <UserPreferencesProvider>
              <Routes>
            {/* Public routes */}
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/privacy" element={<PrivacyPolicyPage />} />
            <Route path="/terms" element={<TermsPage />} />
            <Route path="/reconsent" element={<ProtectedRoute><ReConsentPage /></ProtectedRoute>} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            {/* The invitation email links here (?token=...); public so an
                anonymous invitee can create their account through it, and a
                signed-in invitee can join with one tap. */}
            <Route path="/invite" element={<AcceptInvitationPage />} />
            {/* Requires auth: email change token is validated against the logged-in user's ID.
                Users opening the link in a new session must log in first, then re-click the link. */}
            <Route path="/confirm-email-change" element={<ProtectedRoute><ConfirmEmailChangePage /></ProtectedRoute>} />

            {/* Protected routes */}
            <Route path="/*" element={<ProtectedApp />} />
            </Routes>
            </UserPreferencesProvider>
          </ThemeProvider>
        </LanguageProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}

export default App
