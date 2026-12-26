import axios from 'axios';
import type { AxiosError } from 'axios';
import { getRuntimeApiUrl } from '../runtimeConfig';
import type {
  User, Token, LoginRequest, RegisterRequest, Workspace, WorkspaceSummary, WorkspaceMember, AddMemberRequest,
  AddMemberResponse, WorkspaceInvitation, AcceptInvitationInput, UserPreferences, UserWorkspaceSettings, PlannedPageSettings, TransactionsPageSettings,
  TransfersPageSettings, HomeLayoutSettings, AccountDeleteCheck, ConsentStatus, LegalDoc, TwoFAStatus,
  TwoFASetupResponse, TwoFAVerifySetupResponse, TwoFARegenerateResponse, TransactionTotalsResponse,
  PlannedTransactionTotalsResponse, FrequentDescriptionsResponse, CurrentBalancesResponse,
  CashFlowResponse,
  BalanceHistoryResponse,
  PeriodPaceResponse, PeriodPaceCompare,
  ImportResult, Account, AccountArchiveResponse, AccountBalance, AccountUsage, AccountType, CatalogCurrency, EnabledCurrencyRow, CurrencyUsage, PublicCurrency, Bookmark, Budget,
  BudgetUsage, Favorite, Tag,
  Cadence, Period, PeriodRange, Category, CategoryBudget, CategoryMergeRecord, CategoryMergeResult,
  MergePreview, Transaction, TransactionType, Transfer, PlannedTransaction, PlannedType,
  RecurringTransaction, CategoryUsage,
  BudgetSummaryResponse, BudgetHistoryResponse, PaginatedResponse, TransactionItemsResponse, TransactionItemInput,
  TransactionAttachment, ExtractionConfig, ExtractionResult,
  Receipt, ReceiptDetail, ReceiptListResponse, HomeAttentionResponse, CalendarResponse, CalendarPageSettings,
  CalendarLayerValue,
  AppNotification,
  NotificationKind,
  NotificationRule,
  NotificationSettings,
  TransferDestination,
  TransferPerson,
} from '../types';

// Allows internal per-request flags to be set on the axios config object
// without unsafe casts at the producer/consumer sites.
declare module 'axios' {
  interface AxiosRequestConfig {
    /** Response interceptor must not attempt a token refresh for this request. */
    _skipAuthRefresh?: boolean;
    /** The interceptor already refreshed and replayed this request once. A
        second 401 must sign the user out instead of refreshing again. */
    _retriedAfterRefresh?: boolean;
  }
}

// ============= Ordering types (shared with page call sites) =============
export type TransactionOrdering =
  | '-date' | 'date' | '-description' | 'description'
  | '-amount' | 'amount' | '-type' | 'type'
  | '-category__name' | 'category__name' | '-account__name' | 'account__name'
  | '-currency__code' | 'currency__code';

export type PlannedTransactionOrdering =
  | '-name' | 'name' | '-amount' | 'amount'
  | '-status' | 'status' | '-planned_date' | 'planned_date'
  | '-type' | 'type'
  | '-category__name' | 'category__name'
  | '-account__name' | 'account__name' | '-currency__code' | 'currency__code';

// ============= Base URL =============
/** Base API URL for requests that bypass the axios instance (the keepalive
 *  DELETE in hooks/useDeferredDelete.tsx - fetch survives page teardown,
 *  axios does not). Single source of the expression: the axios baseURL
 *  below and any out-of-band request must resolve identically. */
export const getApiBaseUrl = (): string =>
  getRuntimeApiUrl() || import.meta.env.VITE_API_URL || 'http://localhost:8000/api';

const api = axios.create({
  // Deployed images override the API URL via /config.js (see
  // runtimeConfig.ts); the Vite env var only reaches host dev builds
  // (it is baked at build time); localhost is the last resort.
  baseURL: getApiBaseUrl(),
  withCredentials: true,
  paramsSerializer: {
    indexes: null, // This removes the brackets from array parameters
  },
});

// ============= Token Management =============
const TOKEN_KEY = 'owlgarth_token';
const REFRESH_TOKEN_KEY = 'owlgarth_refresh_token';

export const setAuthToken = (token: string): void => {
  localStorage.setItem(TOKEN_KEY, token);
  api.defaults.headers.common['Authorization'] = `Bearer ${token}`;
};

export const getAuthToken = (): string | null => {
  return localStorage.getItem(TOKEN_KEY);
};

export const setRefreshToken = (token: string): void => {
  localStorage.setItem(REFRESH_TOKEN_KEY, token);
};

export const getRefreshToken = (): string | null => {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
};

export const clearAuthToken = (): void => {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  delete api.defaults.headers.common['Authorization'];
};

// Set token from localStorage on app start
const savedToken = getAuthToken();
if (savedToken) {
  api.defaults.headers.common['Authorization'] = `Bearer ${savedToken}`;
}

// ============= Language =============
/** Keep the API's Accept-Language header in sync with the UI language so
 *  backend error details arrive translated once the backend starts honoring
 *  it. Global default on the axios instance - same shape as setAuthToken. */
export const setApiLanguage = (code: string): void => {
  api.defaults.headers.common['Accept-Language'] = code;
};

// Seed the header from the stored language on app start (savedToken precedent).
const savedLanguage = localStorage.getItem('owlgarth_language');
if (savedLanguage) {
  setApiLanguage(savedLanguage);
}

// Response interceptor - handle 401 with token refresh
let isRefreshing = false;
let failedQueue: Array<{ resolve: (value: unknown) => void; reject: (reason: unknown) => void }> = [];

const processQueue = (error: unknown) => {
  failedQueue.forEach(({ resolve, reject }) => {
    if (error) {
      reject(error);
    } else {
      resolve(undefined);
    }
  });
  failedQueue = [];
};

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config;
    if (error.response?.status === 401 && originalRequest) {
      // Prevent deadlock: if the refresh request itself returns 401,
      // reject immediately so the outer catch handles cleanup.
      if (originalRequest._skipAuthRefresh) {
        return Promise.reject(error);
      }

      // One refresh already happened for this request and it still answered
      // 401, so refreshing again would loop forever: clear the session and
      // send the user to sign-in instead.
      if (originalRequest._retriedAfterRefresh) {
        clearAuthToken();
        const isAuthRoute = window.location.pathname === '/login' || window.location.pathname === '/register';
        if (!isAuthRoute) {
          window.location.href = '/login';
        }
        return Promise.reject(error);
      }

      const refreshToken = getRefreshToken();
      if (!refreshToken) {
        clearAuthToken();
        const isAuthRoute = window.location.pathname === '/login' || window.location.pathname === '/register';
        if (!isAuthRoute) {
          window.location.href = '/login';
        }
        return Promise.reject(error);
      }

      if (isRefreshing) {
        originalRequest._retriedAfterRefresh = true;
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then(() => {
          originalRequest.headers.Authorization = `Bearer ${getAuthToken()}`;
          return api(originalRequest);
        });
      }

      isRefreshing = true;
      try {
        const response = await authApi.refresh(refreshToken);
        if (response.access_token) {
          setAuthToken(response.access_token);
          if (response.refresh_token) {
            setRefreshToken(response.refresh_token);
          }
          originalRequest.headers.Authorization = `Bearer ${response.access_token}`;
          originalRequest._retriedAfterRefresh = true;
          processQueue(null);
          return api(originalRequest);
        } else {
          clearAuthToken();
          processQueue(error);
          const isAuthRoute = window.location.pathname === '/login' || window.location.pathname === '/register';
          if (!isAuthRoute) {
            window.location.href = '/login';
          }
          return Promise.reject(error);
        }
      } catch (refreshError) {
        clearAuthToken();
        processQueue(refreshError);
        const isAuthRoute = window.location.pathname === '/login' || window.location.pathname === '/register';
        if (!isAuthRoute) {
          window.location.href = '/login';
        }
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }
    return Promise.reject(error);
  }
);

// ============= Legal API =============
export const legalApi = {
  getTerms: (): Promise<LegalDoc> =>
    api.get<LegalDoc>('/legal/terms').then(res => res.data),

  getPrivacy: (): Promise<LegalDoc> =>
    api.get<LegalDoc>('/legal/privacy').then(res => res.data),
};

// ============= Currencies API =============
export const currenciesApi = {
  catalog: (): Promise<CatalogCurrency[]> =>
    api.get<CatalogCurrency[]>('/currencies').then(res => res.data),
  /** Signed-out surfaces (the register form) read the public catalog: the
      full ISO 4217 list without an auth header, server-cached for a day.
      Returns plain {code, name, symbol, decimals} rows - no ids, no custom
      flag. */
  publicCatalog: (): Promise<PublicCurrency[]> =>
    api.get<PublicCurrency[]>('/currencies/public-catalog').then(res => res.data),
  /** The enabled list rows carry the usage summary and the hidden flag
      (EnabledCurrencyOut) - the POST enable/custom and PUT reorder
      responses below stay plain catalog rows. */
  enabled: (): Promise<EnabledCurrencyRow[]> =>
    api.get<EnabledCurrencyRow[]>('/workspaces/enabled-currencies').then(res => res.data),
  enable: (code: string): Promise<CatalogCurrency> =>
    api.post<CatalogCurrency>('/workspaces/enabled-currencies', { code }).then(res => res.data),
  createCustom: (data: { code: string; name: string; symbol: string; decimals?: number }): Promise<CatalogCurrency> =>
    api.post<CatalogCurrency>('/workspaces/enabled-currencies', { ...data, custom: true }).then(res => res.data),
  /** With removeFromBudgets the budget currency-set rows holding the code
      are deleted in the same request; every other reference still blocks
      server-side. */
  disable: (code: string, removeFromBudgets = false): Promise<void> =>
    api.delete(`/workspaces/enabled-currencies/${code}`, {
      params: removeFromBudgets ? { remove_from_budgets: true } : undefined,
    }).then(() => undefined),
  /** What references an enabled currency: six counts plus the budgets
      whose currency set holds it - the remove sheet's routing facts. */
  usage: (code: string): Promise<CurrencyUsage> =>
    api.get<CurrencyUsage>(`/workspaces/enabled-currencies/${code}/usage`).then(res => res.data),
  /** Hide or un-hide: changes only what pickers offer for NEW records.
      Returns the full enriched row. Hiding the main currency is rejected
      server-side (400 main_currency_hidden). */
  setHidden: (code: string, isHidden: boolean): Promise<EnabledCurrencyRow> =>
    api.patch<EnabledCurrencyRow>(`/workspaces/enabled-currencies/${code}`, { is_hidden: isHidden }).then(res => res.data),
  /** Pure reorder: `codes` must be exactly the currently-enabled set (same
      members, any order); first entry = primary. The response rows are
      plain catalog rows (no usage/hidden flag) - callers refetch the
      enabled list instead of trusting this body, also because making a
      hidden currency main clears its flag server-side. */
  reorder: (codes: string[]): Promise<CatalogCurrency[]> =>
    api.put<CatalogCurrency[]>('/workspaces/enabled-currencies', { currency_codes: codes }).then(res => res.data),
};

// ============= Accounts API =============
export const accountsApi = {
  list: (includeArchived = false): Promise<Account[]> =>
    api.get<Account[]>('/accounts', { params: { include_archived: includeArchived } }).then(res => res.data),
  get: (id: number): Promise<Account> =>
    api.get<Account>(`/accounts/${id}`).then(res => res.data),
  create: (data: { name: string; type: AccountType; currency_code: string; opening_balance?: string; display_order?: number; is_default_for_currency?: boolean; icon?: string | null; color?: string | null; note?: string | null; exclude_from_totals?: boolean }): Promise<Account> =>
    api.post<Account>('/accounts', data).then(res => res.data),
  update: (id: number, data: { name?: string; type?: AccountType; opening_balance?: string; display_order?: number; is_default_for_currency?: boolean; icon?: string | null; color?: string | null; note?: string | null; exclude_from_totals?: boolean }): Promise<Account> =>
    api.put<Account>(`/accounts/${id}`, data).then(res => res.data),
  delete: (id: number) => api.delete(`/accounts/${id}`),
  /** Archive response carries the default handover: the account that
      received the currency's default flag as a result of the operation,
      null when nothing was handed over. */
  setArchive: (id: number, isArchived: boolean): Promise<AccountArchiveResponse> =>
    api.patch<AccountArchiveResponse>(`/accounts/${id}/archive`, { is_archived: isArchived }).then(res => res.data),
  balance: (id: number): Promise<AccountBalance> =>
    api.get<AccountBalance>(`/accounts/${id}/balance`).then(res => res.data),
  /** Remove preview: one record count per family, the computed balance and
      can_delete - the remove sheet's facts. */
  usage: (id: number): Promise<AccountUsage> =>
    api.get<AccountUsage>(`/accounts/${id}/usage`).then(res => res.data),
  /** Rewrite display_order over the active accounts: `accountIds` must be
      exactly the workspace's active set (any other list answers 400
      account_order_mismatch). Returns the rows in the submitted order. */
  reorder: (accountIds: number[]): Promise<Account[]> =>
    api.patch<Account[]>('/accounts/order', { account_ids: accountIds }).then(res => res.data),
};

// ============= Budgets & Periods API =============
/** Writable budget fields (create/update payloads). Icon and color hold
    appearance registry KEYS (components/common/IconColorPicker.tsx reads the
    shared backend/common/appearance.json), never hex values. */
export interface BudgetInput {
  name?: string;
  /** Free-form informational note; null clears it. */
  description?: string | null;
  cadence?: Cadence;
  cadence_weeks?: number | null;
  cadence_anchor?: string | null;
  /** The day of the month a MONTHLY period runs from, 1 to 28 (1 default).
      Also accepted by update; other cadences ignore it server-side. */
  month_start_day?: number | null;
  icon?: string | null;
  color?: string | null;
  /** Ordered set of workspace-enabled ISO codes; index 0 = shown first in the
      budget table. Empty array = automatic (data-driven) currency list. */
  currency_codes?: string[];
}

/** Create payload: BudgetInput plus the create-only starting-point fields
    (the create page seeds categories either by name or from another budget).
    Update does not accept the starting-point keys. */
export interface BudgetCreateInput extends BudgetInput {
  /** Create this budget from another workspace budget: copies its active
      categories and its newest period plan into the new budget. */
  copy_from_budget_id?: number | null;
  /** Categories created by name (the create page's starter set, already in
      the UI language). Max 30 names server-side. */
  category_names?: string[];
}

export const budgetsApi = {
  list: (includeInactive = false): Promise<Budget[]> =>
    api.get<Budget[]>('/budgets', { params: { include_inactive: includeInactive } }).then(res => res.data),
  get: (id: number): Promise<Budget> =>
    api.get<Budget>(`/budgets/${id}`).then(res => res.data),
  create: (data: BudgetCreateInput): Promise<Budget> =>
    api.post<Budget>('/budgets', data).then(res => res.data),
  update: (id: number, data: BudgetInput): Promise<Budget> =>
    api.put<Budget>(`/budgets/${id}`, data).then(res => res.data),
  delete: (id: number) => api.delete(`/budgets/${id}`),
  setArchive: (id: number, isActive: boolean): Promise<Budget> =>
    api.patch<Budget>(`/budgets/${id}/archive`, { is_active: isActive }).then(res => res.data),
  /** What deleting this budget would change (the delete confirmation's
      counts). */
  usage: (id: number): Promise<BudgetUsage> =>
    api.get<BudgetUsage>(`/budgets/${id}/usage`).then(res => res.data),

  listPeriods: (budgetId: number): Promise<Period[]> =>
    api.get<Period[]>(`/budgets/${budgetId}/periods`).then(res => res.data),
  currentPeriod: (budgetId: number, date?: string): Promise<Period> =>
    api.get<Period>(`/budgets/${budgetId}/periods/current`, { params: date ? { date } : undefined }).then(res => res.data),
  createPeriod: (budgetId: number, data: { name: string; start_date: string; end_date: string }): Promise<Period> =>
    api.post<Period>(`/budgets/${budgetId}/periods`, data).then(res => res.data),
  updatePeriod: (budgetId: number, periodId: number, data: { name?: string; start_date?: string; end_date?: string }): Promise<Period> =>
    api.put<Period>(`/budgets/${budgetId}/periods/${periodId}`, data).then(res => res.data),
  deletePeriod: (budgetId: number, periodId: number) =>
    api.delete(`/budgets/${budgetId}/periods/${periodId}`),
  /** Next-period preview: the derived range of the period that stepping
      past the newest one would create (newest end + 1, same clamp the
      lazy materialization uses) - nothing is persisted. */
  nextPeriod: (budgetId: number): Promise<PeriodRange> =>
    api.get<PeriodRange>(`/budgets/${budgetId}/periods/next`).then(res => res.data),

  /** Bulk plan operations (admin-gated server-side). Every one returns the
      updated period: its plan_copied_from/plan_edited_at provenance tells
      whether the plan is still a pristine copy. clear zeroes every planned
      amount but keeps the rows; copy replaces the plan with another
      period's plan of the SAME budget; apply-forward copies the listed
      categories' amounts from this period into every later period. */
  clearPlan: (budgetId: number, periodId: number): Promise<Period> =>
    api.post<Period>(`/budgets/${budgetId}/periods/${periodId}/plan/clear`).then(res => res.data),
  copyPlan: (budgetId: number, periodId: number, fromPeriodId: number): Promise<Period> =>
    api.post<Period>(`/budgets/${budgetId}/periods/${periodId}/plan/copy`, { from_period_id: fromPeriodId }).then(res => res.data),
  applyPlanForward: (budgetId: number, periodId: number, categoryIds: number[]): Promise<Period> =>
    api.post<Period>(`/budgets/${budgetId}/periods/${periodId}/plan/apply-forward`, { category_ids: categoryIds }).then(res => res.data),

  listAllCategories: (includeArchived = false): Promise<Category[]> =>
    api.get<Category[]>('/budgets/categories', { params: { include_archived: includeArchived } }).then(res => res.data),
  listCategories: (budgetId: number, includeArchived = false): Promise<Category[]> =>
    api.get<Category[]>(`/budgets/${budgetId}/categories`, { params: { include_archived: includeArchived } }).then(res => res.data),
  createCategory: (budgetId: number, data: { name: string; icon?: string | null; color?: string | null }): Promise<Category> =>
    api.post<Category>(`/budgets/${budgetId}/categories`, data).then(res => res.data),
  updateCategory: (budgetId: number, categoryId: number, data: { name: string; icon?: string | null; color?: string | null }): Promise<Category> =>
    api.put<Category>(`/budgets/${budgetId}/categories/${categoryId}`, data).then(res => res.data),
  setCategoryArchive: (budgetId: number, categoryId: number, isArchived: boolean): Promise<Category> =>
    api.patch<Category>(`/budgets/${budgetId}/categories/${categoryId}/archive`, { is_archived: isArchived }).then(res => res.data),
  /** The merge: the category that keeps the history is the URL's
      category, the body names the source that goes away. The response
      carries merge_id - the undo record, undoable for 24 hours. */
  mergeCategory: (budgetId: number, categoryId: number, sourceCategoryId: number): Promise<CategoryMergeResult> =>
    api.post<CategoryMergeResult>(`/budgets/${budgetId}/categories/${categoryId}/merge`, { source_category_id: sourceCategoryId }).then(res => res.data),
  /** Read-only mirror of the merge: what moving the source category's
      rows and plans into the target would change (merge sheet's preview). */
  categoryMergePreview: (budgetId: number, sourceCategoryId: number, targetCategoryId: number): Promise<MergePreview> =>
    api.get<MergePreview>(`/budgets/${budgetId}/categories/${sourceCategoryId}/merge-preview`, { params: { into: targetCategoryId } }).then(res => res.data),
  /** The undoable merges into one category (within the 24-hour window),
      newest first - the kept category's undo menu entries. */
  listCategoryMerges: (budgetId: number, categoryId: number): Promise<CategoryMergeRecord[]> =>
    api.get<CategoryMergeRecord[]>(`/budgets/${budgetId}/categories/${categoryId}/merges`).then(res => res.data),
  /** Undo a merge within its window: the source category is recreated
      with its rows and plans; the record is consumed on success. */
  undoCategoryMerge: (budgetId: number, mergeId: number): Promise<Category> =>
    api.post<Category>(`/budgets/${budgetId}/categories/merges/${mergeId}/undo`).then(res => res.data),
  /** Atomic neighbor swap over the active rows (archived neighbors are
      skipped); returns the moved category - callers invalidate the
      category lists. */
  moveCategory: (budgetId: number, categoryId: number, direction: 'up' | 'down'): Promise<Category> =>
    api.post<Category>(`/budgets/${budgetId}/categories/${categoryId}/move`, { direction }).then(res => res.data),
  /** What a category is used by (delete sheet): the merge preview's same
      five counts - the rows a delete uncategorizes - plus the planned
      amounts the delete cascades away. */
  categoryUsage: (budgetId: number, categoryId: number): Promise<CategoryUsage> =>
    api.get<CategoryUsage>(`/budgets/${budgetId}/categories/${categoryId}/usage`).then(res => res.data),
  deleteCategory: (budgetId: number, categoryId: number) =>
    api.delete(`/budgets/${budgetId}/categories/${categoryId}`),

  listCategoryBudgets: (budgetId: number, periodId: number): Promise<CategoryBudget[]> =>
    api.get<CategoryBudget[]>(`/budgets/${budgetId}/periods/${periodId}/category-budgets`).then(res => res.data),
  setCategoryBudget: (budgetId: number, periodId: number, data: { category_id: number; currency_code: string; amount: string }): Promise<CategoryBudget> =>
    api.put<CategoryBudget>(`/budgets/${budgetId}/periods/${periodId}/category-budgets`, data).then(res => res.data),
  deleteCategoryBudget: (budgetId: number, periodId: number, categoryBudgetId: number) =>
    api.delete(`/budgets/${budgetId}/periods/${periodId}/category-budgets/${categoryBudgetId}`),
};

// ============= Bookmarks API =============
/** Full-replace update payload (PUT /bookmarks/{id}): name/icon/color plus
    the editable target facets - params for the list kinds and currency_code
    for budget bookmarks. Full replace means every key is always sent
    (params: {} for budget/account rows); the kind and the budget or
    account themselves are not editable. Icon holds a registry key from
    components/bookmarks/bookmarkMeta.tsx; color holds a swatch KEY from
    BOOKMARK_COLOR_KEYS (index.css --bookmark-c-<key> variables), never hex. */
export interface BookmarkInput {
  name: string;
  icon: string | null;
  color: string | null;
  currency_code: string | null;
  params: Record<string, string>;
}

/** Full create payload. The target shape per kind: budget bookmarks carry
    budget_id + currency_code and no params, account bookmarks account_id
    and no params, list bookmarks params (possibly empty - a plain page
    link). A date range exactly equal to the current week/month/year is
    saved inside params as `range` instead of concrete from/to dates. */
export interface BookmarkCreateInput {
  kind: 'budget' | 'transactions' | 'planned' | 'transfers' | 'account';
  name: string;
  icon?: string | null;
  color?: string | null;
  budget_id?: number;
  account_id?: number;
  currency_code?: string;
  /** Saved URL query params of the list pages ('page' omitted). */
  params?: Record<string, string>;
}

export const bookmarksApi = {
  /** All of the user's bookmarks in the current workspace, ordered by
      position; consumers filter client-side (is_pinned drives visibility). */
  list: (): Promise<Bookmark[]> =>
    api.get<Bookmark[]>('/bookmarks').then(res => res.data),
  create: (data: BookmarkCreateInput): Promise<Bookmark> =>
    api.post<Bookmark>('/bookmarks', data).then(res => res.data),
  /** Full-replace of the editable fields (see BookmarkInput) - the kind and
      the budget or account stay fixed. */
  update: (id: number, data: BookmarkInput): Promise<Bookmark> =>
    api.put<Bookmark>(`/bookmarks/${id}`, data).then(res => res.data),
  /** Partial pinned update - pinned is the one visibility setting. */
  setVisibility: (id: number, data: { is_pinned?: boolean }): Promise<Bookmark> =>
    api.patch<Bookmark>(`/bookmarks/${id}/visibility`, data).then(res => res.data),
  /** Atomic neighbor swap; returns the moved bookmark - callers invalidate the list. */
  move: (id: number, direction: 'up' | 'down'): Promise<Bookmark> =>
    api.post<Bookmark>(`/bookmarks/${id}/move`, { direction }).then(res => res.data),
  /** Atomically replaces the list order with the given full id list (the
      manage page's Undo restore). The ids must be exactly the user's own
      full bookmark set in the current workspace - anything else is a 400
      order_mismatch; an empty list is a 422. Callers invalidate the list. */
  setOrder: (ids: number[]): Promise<void> =>
    api.put('/bookmarks/order', { ids }).then(() => undefined),
  delete: (id: number): Promise<void> =>
    api.delete(`/bookmarks/${id}`).then(() => undefined),
};

// ============= Favorites API =============
/** Full favorite payload - the create body AND the full-replace update
    body (FavoriteUpdate is a full replace, so every key is always sent,
    with null as the cleared value). */
export interface FavoriteInput {
  name: string;
  type: 'income' | 'expense';
  description: string;
  amount: string | null;
  account_id: number | null;
  category_id: number | null;
  note: string | null;
}

export const favoritesApi = {
  /** All of the user's favorites in the current workspace, ordered by position. */
  list: (): Promise<Favorite[]> =>
    api.get<Favorite[]>('/favorites').then(res => res.data),
  create: (data: FavoriteInput): Promise<Favorite> =>
    api.post<Favorite>('/favorites', data).then(res => res.data),
  /** Full-replace update - send every FavoriteInput key (null clears). */
  update: (id: number, data: FavoriteInput): Promise<Favorite> =>
    api.put<Favorite>(`/favorites/${id}`, data).then(res => res.data),
  /** Atomic neighbor swap; returns the moved favorite - callers invalidate the list. */
  move: (id: number, direction: 'up' | 'down'): Promise<Favorite> =>
    api.post<Favorite>(`/favorites/${id}/move`, { direction }).then(res => res.data),
  delete: (id: number): Promise<void> =>
    api.delete(`/favorites/${id}`).then(() => undefined),
};

// ============= Tags API =============
/** Editable tag fields (the create body AND the full-replace update body).
    color holds a palette KEY from the shared appearance registry, never hex -
    an unknown key is a schema 422. */
export interface TagCreateInput {
  name: string;
  color?: string | null;
}

export const tagsApi = {
  /** All of the workspace's shared tags, name-ordered. */
  list: (): Promise<Tag[]> =>
    api.get<Tag[]>('/transactions/tags').then(res => res.data),
  /** Case-insensitive per-workspace name uniqueness - a duplicate is a 400. */
  create: (data: TagCreateInput): Promise<Tag> =>
    api.post<Tag>('/transactions/tags', data).then(res => res.data),
  /** Full-replace of name/color - send every TagCreateInput key (null clears). */
  update: (id: number, data: TagCreateInput): Promise<Tag> =>
    api.put<Tag>(`/transactions/tags/${id}`, data).then(res => res.data),
  /** Deletes the tag; the backend removes it from every transaction. */
  delete: (id: number): Promise<void> =>
    api.delete(`/transactions/tags/${id}`).then(() => undefined),
};

// ============= Transactions API =============
export interface TransactionInput {
  date: string;
  description: string;
  /** Always send the key (null clears) - update is full-replace, so an
      absent key would silently clear a stored note. */
  note?: string | null;
  type: TransactionType;
  amount: string;
  account_id?: number | null;
  /** Own currency. Derived server-side from the account when omitted with an
      account set; required (and enabled-only) when account-less. */
  currency_code?: string | null;
  category_id?: number | null;
  original_amount?: string | null;
  original_currency_code?: string | null;
  /** Always send the key, even as null (full-replace PUT): null = the
      informational-only facet and deletes any linked adjustment on update;
      a valid id auto-creates/updates a linked adjustment on that account
      (must be an active account holding the facet currency). */
  original_account_id?: number | null;
  /** Tag ids, full-replace like every TransactionCreate field: an absent or
      empty list CLEARS the transaction's tags, so every update payload must
      echo the current ids (verbatim from the loaded row). Max 20. */
  tags?: number[];
  items?: TransactionItemInput[];
  /** Create only: the category of what the items leave uncovered. */
  remainder_category_id?: number | null;
}

export const transactionsApi = {
  getAll: (params?: { date_from?: string; date_to?: string; account_id?: number[]; category_id?: number[]; tag_id?: number[]; budget_id?: number[]; transaction_type?: string[]; currency_code?: string[]; search?: string; amount_gte?: number; amount_lte?: number; uncategorized?: boolean; ordering?: TransactionOrdering; page?: number; page_size?: number }): Promise<PaginatedResponse<Transaction>> =>
    api.get<PaginatedResponse<Transaction>>('/transactions', { params }).then(res => res.data),
  get: (id: number): Promise<Transaction> =>
    api.get<Transaction>(`/transactions/${id}`).then(res => res.data),
  getTotals: (params?: { date_from?: string; date_to?: string; account_id?: number[]; category_id?: number[]; tag_id?: number[]; budget_id?: number[]; transaction_type?: string[]; currency_code?: string[]; search?: string; amount_gte?: number; amount_lte?: number; uncategorized?: boolean; group_by?: 'type' | 'category' | 'type,category' }): Promise<TransactionTotalsResponse> =>
    api.get<TransactionTotalsResponse>('/transactions/totals', { params }).then(res => res.data),
  /** Filtered JSON export (blob). Honors only date_from/date_to and a single
      transaction_type - the backend route accepts no other filter params. */
  exportView: (params?: { date_from?: string; date_to?: string; transaction_type?: string }): Promise<Blob> =>
    api.get('/transactions/export/', { responseType: 'blob', params }).then(res => res.data),
  create: (data: TransactionInput, opts?: { idempotencyKey?: string }): Promise<Transaction> =>
    api.post<Transaction>('/transactions', data, {
      ...(opts?.idempotencyKey ? { headers: { 'Idempotency-Key': opts.idempotencyKey } } : {}),
    }).then(res => res.data),
  update: (id: number, data: TransactionInput): Promise<Transaction> =>
    api.put<Transaction>(`/transactions/${id}`, data).then(res => res.data),
  delete: (id: number) => api.delete(`/transactions/${id}`),
  getFrequentDescriptions: (params?: { transaction_type?: string[]; limit?: number }): Promise<FrequentDescriptionsResponse> =>
    api.get<FrequentDescriptionsResponse>('/transactions/frequent-descriptions', { params }).then(res => res.data),

  listItems: (transactionId: number): Promise<TransactionItemsResponse> =>
    api.get<TransactionItemsResponse>(`/transactions/${transactionId}/items`).then(res => res.data),
  /** Omitted remainder parameters leave the stored remainder row's category
   *  and name unchanged; only send a key when the user actually set it. */
  replaceItems: (
    transactionId: number,
    items: TransactionItemInput[],
    remainderCategoryId?: number | null,
    remainderName?: string | null,
  ): Promise<TransactionItemsResponse> =>
    api.put<TransactionItemsResponse>(`/transactions/${transactionId}/items`, {
      items,
      ...(remainderCategoryId !== undefined ? { remainder_category_id: remainderCategoryId } : {}),
      ...(remainderName !== undefined ? { remainder_name: remainderName } : {}),
    }).then(res => res.data),

  listAttachments: (transactionId: number): Promise<TransactionAttachment[]> =>
    api.get<TransactionAttachment[]>(`/transactions/${transactionId}/attachments`).then(res => res.data),
  uploadAttachment: (transactionId: number, file: File): Promise<TransactionAttachment> => {
    const form = new FormData();
    form.append('file', file);
    return api.post<TransactionAttachment>(`/transactions/${transactionId}/attachments`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }).then(res => res.data);
  },
  deleteAttachment: (transactionId: number, attachmentId: number): Promise<void> =>
    api.delete(`/transactions/${transactionId}/attachments/${attachmentId}`).then(() => undefined),
  downloadAttachment: (transactionId: number, attachmentId: number): Promise<Blob> =>
    api.get(`/transactions/${transactionId}/attachments/${attachmentId}/download`, { responseType: 'blob' }).then(res => res.data),

  extractionConfig: (): Promise<ExtractionConfig> =>
    api.get<ExtractionConfig>('/transactions/extraction/config').then(res => res.data),
  extractAttachment: (transactionId: number, attachmentId: number): Promise<ExtractionResult> =>
    api.post<ExtractionResult>(`/transactions/${transactionId}/attachments/${attachmentId}/extract`).then(res => res.data),
  getExtraction: (transactionId: number, attachmentId: number): Promise<ExtractionResult> =>
    api.get<ExtractionResult>(`/transactions/${transactionId}/attachments/${attachmentId}/extraction`).then(res => res.data),
};

/** Body of POST /receipts/{id}/confirm: the transaction the receipt becomes. */
export interface ReceiptConfirmInput extends TransactionInput {
  /** Category of the server-owned remainder row. Null or omitted leaves it inheriting the transaction category. */
  remainder_category_id?: number | null;
}

// ============= Receipts API =============
/** Every receipts endpoint answers a viewer with 403: only writers call these. */
export const receiptsApi = {
  /** Stores one photo or PDF and returns the receipt as queued or waiting. */
  upload: (file: File, onProgress?: (percent: number) => void): Promise<Receipt> => {
    const form = new FormData();
    form.append('file', file);
    return api.post<Receipt>('/receipts', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: onProgress
        ? (event) => {
            if (event.total) onProgress(Math.round((event.loaded / event.total) * 100));
          }
        : undefined,
    }).then(res => res.data);
  },
  /** Open receipts, newest first, with per-state counts. */
  list: (): Promise<ReceiptListResponse> =>
    api.get<ReceiptListResponse>('/receipts').then(res => res.data),
  /** One receipt, saved ones included, with its suggestions and possible duplicates. */
  get: (id: number): Promise<ReceiptDetail> =>
    api.get<ReceiptDetail>(`/receipts/${id}`).then(res => res.data),
  /** The stored bytes. 404 (code file_missing) once the receipt became a transaction. */
  file: (id: number): Promise<Blob> =>
    api.get<Blob>(`/receipts/${id}/file`, { responseType: 'blob' }).then(res => res.data),
  /** Queues another read and returns the receipt as it stands. */
  retry: (id: number): Promise<Receipt> =>
    api.post<Receipt>(`/receipts/${id}/retry`).then(res => res.data),
  remove: (id: number): Promise<void> =>
    api.delete(`/receipts/${id}`).then(() => undefined),
  /** Saves the receipt as a transaction; works from every open state. */
  confirm: (id: number, data: ReceiptConfirmInput, opts?: { idempotencyKey?: string }): Promise<Transaction> =>
    api.post<Transaction>(`/receipts/${id}/confirm`, data, {
      ...(opts?.idempotencyKey ? { headers: { 'Idempotency-Key': opts.idempotencyKey } } : {}),
    }).then(res => res.data),
};

// ============= Transfers API =============
export interface TransferInput {
  /** One of the two is null when the money goes to or comes from a person. */
  from_account_id: number | null;
  to_account_id: number | null;
  counterparty?: string;
  from_amount: string;
  to_amount?: string | null;
  date: string;
  description?: string;
}

/** Money moved to an account in another workspace; both ids are real. */
export type TransferBetweenInput = Pick<TransferInput, 'from_amount' | 'to_amount' | 'date' | 'description'> & {
  from_account_id: number;
  to_account_id: number;
};

/** Changes both halves; the accounts cannot change. */
export type TransferBetweenPatch = Partial<Pick<TransferInput, 'from_amount' | 'to_amount' | 'date' | 'description'>>;

export const transfersApi = {
  getAll: (params?: { date_from?: string; date_to?: string; account_id?: number; counterparty?: string; page?: number; page_size?: number }): Promise<PaginatedResponse<Transfer>> =>
    api.get<PaginatedResponse<Transfer>>('/transfers', { params }).then(res => res.data),
  /** Everyone money was sent to or received from, the latest first. */
  people: (): Promise<TransferPerson[]> =>
    api.get<TransferPerson[]>('/transfers/people').then(res => res.data),
  get: (id: number): Promise<Transfer> =>
    api.get<Transfer>(`/transfers/${id}`).then(res => res.data),
  create: (data: TransferInput): Promise<Transfer> =>
    api.post<Transfer>('/transfers', data).then(res => res.data),
  update: (id: number, data: TransferInput): Promise<Transfer> =>
    api.put<Transfer>(`/transfers/${id}`, data).then(res => res.data),
  destinations: (): Promise<TransferDestination[]> =>
    api.get<TransferDestination[]>('/transfers/destinations').then(res => res.data),
  createBetween: (data: TransferBetweenInput): Promise<Transfer> =>
    api.post<Transfer>('/transfers/between-workspaces', data).then(res => res.data),
  updateBetween: (id: number, data: TransferBetweenPatch): Promise<Transfer> =>
    api.patch<Transfer>(`/transfers/between-workspaces/${id}`, data).then(res => res.data),
  delete: (id: number) => api.delete(`/transfers/${id}`),
};

// ============= Reports API =============
export const reportsApi = {
  budgetSummary: (budgetId: number, periodId: number): Promise<BudgetSummaryResponse> =>
    api.get<BudgetSummaryResponse>('/reports/budget-summary', { params: { budget_id: budgetId, period_id: periodId } }).then(res => res.data),
  budgetHistory: (budgetId: number, limit = 6): Promise<BudgetHistoryResponse> =>
    api.get<BudgetHistoryResponse>('/reports/budget-history', { params: { budget_id: budgetId, limit } }).then(res => res.data),
  currentBalances: (includeArchived = false): Promise<CurrentBalancesResponse> =>
    api.get<CurrentBalancesResponse>('/reports/current-balances', { params: { include_archived: includeArchived } }).then(res => res.data),
  /** Monthly income/spending/net per currency, oldest first, ending with
      the current month (its row carries days_counted - the month is
      partial until it ends). Values are never converted across
      currencies. */
  cashFlow: (months = 6): Promise<CashFlowResponse> =>
    api.get<CashFlowResponse>('/reports/cash-flow', { params: { months } }).then(res => res.data),
  /** Month-end balances per account plus per-currency totals, oldest
      first, ending with the current month. Archived accounts and
      accounts flagged out of the totals are omitted entirely; figures
      stay in their own currency, never converted. */
  balanceHistory: (months = 12): Promise<BalanceHistoryResponse> =>
    api.get<BalanceHistoryResponse>('/reports/balance-history', { params: { months } }).then(res => res.data),
  /** Cumulative spending pace for one budget period, per currency, with
      the comparison period's own series when one exists (a missing
      comparison period comes back with comparison_period null and every
      compare_cumulative null - the caller treats that as no comparison,
      not an error). */
  periodPace: (budgetId: number, periodId: number, compare: PeriodPaceCompare = 'previous'): Promise<PeriodPaceResponse> =>
    api.get<PeriodPaceResponse>('/reports/period-pace', { params: { budget_id: budgetId, period_id: periodId, compare } }).then(res => res.data),
  /** The Home screen's attention counts - counts only, no rows. */
  homeAttention: (): Promise<HomeAttentionResponse> =>
    api.get<HomeAttentionResponse>('/reports/home-attention').then(res => res.data),
  /** The calendar grid over [start_date, end_date] - the range covers at
      most 42 days (a longer one 400s). `layers` selects the entry layers
      (transactions, transfers, planned, forecast); omitted means the
      endpoint default, all but transfers, and an EMPTY array is the
      explicit "no layers" that reaches the wire as a bare `layers=` (the
      backend's unknown-name filter drops the empty value into an empty
      selection) - axios omits an empty array param, which would mean the
      default set instead. The list filters mirror the list endpoints'
      account_id/category_id/currency_code. `per_day` caps each day's
      entries (1-50). Every figure stays in its own currency - never
      converted. */
  calendar: (
    params: {
      start_date: string;
      end_date: string;
      layers?: CalendarLayerValue[];
      per_day?: number;
      account_id?: number[];
      category_id?: number[];
      currency_code?: string[];
    },
  ): Promise<CalendarResponse> => {
    const { layers, account_id, category_id, currency_code, ...rest } = params;
    return api.get<CalendarResponse>('/reports/calendar', {
      params: {
        ...rest,
        ...(layers !== undefined ? { layers: layers.length > 0 ? layers : [''] } : {}),
        // Empty lists and undefined are omitted by the serializer - both
        // mean "no filter", which is what absent params express.
        account_id,
        category_id,
        currency_code,
      },
    }).then(res => res.data);
  },
};

// ============= Planned Transactions API =============
export interface PlannedInput {
  name: string;
  amount: string;
  /** Full-replace PUT: always send - an omitted key resets the row to 'expense' (backend default). */
  type?: PlannedType;
  account_id?: number | null;
  /** Transfers only: the receiving account, or the person's name. An omitted key clears it. */
  to_account_id?: number | null;
  counterparty?: string;
  currency_code?: string | null;
  category_id?: number | null;
  planned_date: string;
  status?: 'pending' | 'done' | 'cancelled';
}

/** Execute overrides - every key optional. An omitted key means "use the
    plan's own value" (planned_date / amount / account / category), so the
    plain no-override path sends {}. The overrides land on the booked
    transaction only - the plan keeps its own values. Note that null is
    the same as omitted for account/category (it falls back to the plan's
    own), so a plan holding an account cannot book account-less through
    this input; the pay form offers no "No account" option there. */
export interface PlannedExecuteInput {
  payment_date?: string;
  amount?: string;
  /** Transfers to an account in another currency: what arrives. */
  to_amount?: string;
  account_id?: number | null;
  category_id?: number | null;
}

export const plannedTransactionsApi = {
  getAll: (params?: { status?: string; account_id?: number[]; type?: string[]; currency_code?: string[]; start_date?: string; end_date?: string; category_id?: number[]; budget_id?: number[]; search?: string; amount_gte?: number; amount_lte?: number; page?: number; page_size?: number; ordering?: PlannedTransactionOrdering; include_overdue?: boolean }): Promise<PaginatedResponse<PlannedTransaction>> =>
    api.get<PaginatedResponse<PlannedTransaction>>('/planned-transactions', { params }).then(res => res.data),
  getTotals: (params?: { status?: string; account_id?: number[]; type?: string[]; currency_code?: string[]; start_date?: string; end_date?: string; category_id?: number[]; budget_id?: number[]; search?: string; amount_gte?: number; amount_lte?: number; group_by?: 'currency' | 'category' | 'type'; include_overdue?: boolean }): Promise<PlannedTransactionTotalsResponse> =>
    api.get<PlannedTransactionTotalsResponse>('/planned-transactions/totals', { params }).then(res => res.data),
  get: (id: number): Promise<PlannedTransaction> =>
    api.get<PlannedTransaction>(`/planned-transactions/${id}`).then(res => res.data),
  /** Filtered JSON export (blob). Honors only status/start_date/end_date -
      the backend route accepts no other filter params. */
  exportView: (params?: { status?: string; start_date?: string; end_date?: string }): Promise<Blob> =>
    api.get('/planned-transactions/export/', { responseType: 'blob', params }).then(res => res.data),
  create: (data: PlannedInput, opts?: { idempotencyKey?: string }): Promise<PlannedTransaction> =>
    api.post<PlannedTransaction>('/planned-transactions', data, {
      ...(opts?.idempotencyKey ? { headers: { 'Idempotency-Key': opts.idempotencyKey } } : {}),
    }).then(res => res.data),
  update: (id: number, data: PlannedInput): Promise<PlannedTransaction> =>
    api.put<PlannedTransaction>(`/planned-transactions/${id}`, data).then(res => res.data),
  delete: (id: number) => api.delete(`/planned-transactions/${id}`),
  /** JSON-body overrides (payment_date moved off the query string in this
      contract); the default empty body executes as planned. */
  execute: (id: number, overrides: PlannedExecuteInput = {}): Promise<PlannedTransaction> =>
    api.post<PlannedTransaction>(`/planned-transactions/${id}/execute`, overrides).then(res => res.data),
  /** Undo a payment: deletes the linked transaction and returns the item
      to pending. The pay notice's Undo action and the record's "Mark as
      unpaid" confirm both land here. */
  unpay: (id: number): Promise<PlannedTransaction> =>
    api.post<PlannedTransaction>(`/planned-transactions/${id}/unpay`).then(res => res.data),
  /** Return a cancelled item to pending (the skip-undo action; the
      dedicated endpoint replaces a full-replace PUT for this one flip). */
  restore: (id: number): Promise<PlannedTransaction> =>
    api.post<PlannedTransaction>(`/planned-transactions/${id}/restore`).then(res => res.data),
};

// ============= Recurring Transactions API =============
export interface RecurringInput {
  name: string;
  amount: string;
  /** Full-replace PUT: always send - an omitted key resets the rule to 'expense' (backend default). */
  type?: PlannedType;
  account_id?: number | null;
  /** Transfers only: the receiving account, or the person's name. An omitted key clears it. */
  to_account_id?: number | null;
  counterparty?: string;
  currency_code?: string | null;
  category_id?: number | null;
  interval_kind: 'daily' | 'weekly' | 'monthly';
  /** Full-replace PUT: always send - an omitted key resets to the backend default (1). */
  interval_count?: number;
  start_date: string;
  /** Full-replace PUT: always send - an omitted key resets to the backend default (1). */
  upfront_count?: number;
  /** Full-replace PUT: always send - an omitted key resets to the backend default (false). Requires an end date (backend 400s materialize_all=true without one); the form resets it when the end date is cleared. */
  materialize_all?: boolean;
  /** Cleared as null under the full-replace PUT, never omitted (a blank string would 422). */
  end_date?: string | null;
  /** Create-only ("make recurring" adoption of a pending planned row); the backend rejects it on update. */
  adopt_planned_id?: number | null;
  /** Full-replace PUT: always send - an omitted key re-activates a paused rule (backend default true). */
  is_active?: boolean;
}

export const recurringTransactionsApi = {
  getAll: (includeInactive = false): Promise<RecurringTransaction[]> =>
    api.get<RecurringTransaction[]>('/recurring-transactions', { params: { include_inactive: includeInactive } }).then(res => res.data),
  get: (id: number): Promise<RecurringTransaction> =>
    api.get<RecurringTransaction>(`/recurring-transactions/${id}`).then(res => res.data),
  create: (data: RecurringInput): Promise<RecurringTransaction> =>
    api.post<RecurringTransaction>('/recurring-transactions', data).then(res => res.data),
  update: (id: number, data: RecurringInput): Promise<RecurringTransaction> =>
    api.put<RecurringTransaction>(`/recurring-transactions/${id}`, data).then(res => res.data),
  delete: (id: number, deletePending = false): Promise<void> =>
    api.delete(`/recurring-transactions/${id}`, { params: { delete_pending: deletePending } }).then(() => undefined),
};

// ============= Auth API =============
export const authApi = {
  register: (data: RegisterRequest): Promise<Token> =>
    api.post<Token>('/auth/register', data, { headers: { Authorization: '' }, _skipAuthRefresh: true }).then(res => res.data),

  login: (data: LoginRequest): Promise<Token> =>
    api.post<Token>('/auth/login', data, { headers: { Authorization: '' }, _skipAuthRefresh: true }).then(res => res.data),

  getCurrentUser: (): Promise<User> =>
    api.get<User>('/users/me').then(res => res.data),

  updateProfile: (data: { full_name?: string; email?: string }): Promise<User> =>
    api.patch<User>('/users/me', data).then(res => res.data),

  changePassword: (currentPassword: string, newPassword: string) =>
    api.put('/users/me/password', { current_password: currentPassword, new_password: newPassword }),

  getPreferences: (): Promise<UserPreferences> =>
    api.get<UserPreferences>('/users/me/preferences').then(res => res.data),

  updatePreferences: (data: { calendar_start_day?: number; font_family?: string; language?: string; number_format?: string; bookmark_visible_limit?: number; theme?: 'system' | 'light' | 'dark'; start_page?: 'home' | 'activity' | 'budget'; density?: 'comfortable' | 'compact'; tutorial_seen?: boolean }): Promise<UserPreferences> =>
    api.patch<UserPreferences>('/users/me/preferences', data).then(res => res.data),

  checkDeletion: (): Promise<AccountDeleteCheck> =>
    api.get<AccountDeleteCheck>('/users/me/deletion-check').then(res => res.data),

  deleteAccount: (password: string): Promise<{ message: string; deleted_workspaces: string[] }> =>
    api.delete('/users/me', { data: { password } }).then(res => res.data),

  resetAccount: (data: { password: string; workspace_name?: string; currency_codes?: string[]; confirm_shared?: boolean }): Promise<{ message: string; deleted_workspaces: string[]; workspace_id: number; workspace_name: string }> =>
    api.post('/users/me/reset', data).then(res => res.data),

  exportData: (): Promise<Blob> =>
    api.get('/users/me/export', { responseType: 'blob' }).then(res => res.data),

  /** Restores an export file. A workspace whose name is taken arrives under a new name. */
  importData: (file: File): Promise<ImportResult> => {
    const form = new FormData();
    form.append('file', file);
    return api.post<ImportResult>('/users/me/import', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }).then(res => res.data);
  },

  getConsentStatus: (): Promise<ConsentStatus> =>
    api.get<ConsentStatus>('/users/me/consent-status').then(res => res.data),

  grantConsent: (consentType: string, version: string) =>
    api.post('/users/me/consents', { consent_type: consentType, version }).then(res => res.data),

  verify2FA: (tempToken: string, code: string): Promise<Token> =>
    api.post<Token>('/auth/verify-2fa', { temp_token: tempToken, code }, { headers: { Authorization: '' }, _skipAuthRefresh: true }).then(res => res.data),

  refresh: (refreshToken: string): Promise<Token> =>
    api.post<Token>('/auth/refresh', { refresh_token: refreshToken }, { headers: { Authorization: '' }, _skipAuthRefresh: true }).then(res => res.data),

  get2FAStatus: (): Promise<TwoFAStatus> =>
    api.get<TwoFAStatus>('/users/me/2fa').then(res => res.data),

  setup2FA: (): Promise<TwoFASetupResponse> =>
    api.post<TwoFASetupResponse>('/users/me/2fa/setup').then(res => res.data),

  verifySetup2FA: (code: string): Promise<TwoFAVerifySetupResponse> =>
    api.post<TwoFAVerifySetupResponse>('/users/me/2fa/verify-setup', { code }).then(res => res.data),

  disable2FA: (password: string): Promise<{ message: string }> =>
    api.post('/users/me/2fa/disable', { password }).then(res => res.data),

  regenerateRecoveryCodes: (password: string): Promise<TwoFARegenerateResponse> =>
    api.post<TwoFARegenerateResponse>('/users/me/2fa/regenerate-codes', { password }).then(res => res.data),

  verifyEmail: (token: string) =>
    api.post('/auth/verify-email', { token }, { headers: { Authorization: '' }, _skipAuthRefresh: true }),

  resendVerification: (email: string) =>
    api.post('/auth/resend-verification', { email }),

  requestEmailChange: (password: string, newEmail: string) =>
    api.post('/auth/request-email-change', { password, new_email: newEmail }),

  confirmEmailChange: (token: string) =>
    api.post('/auth/confirm-email-change', { token }, { headers: { Authorization: '' }, _skipAuthRefresh: true }),

  forgotPassword: (email: string) =>
    api.post('/auth/forgot-password', { email }),

  resetPassword: (data: { uidb64: string; token: string; new_password: string }) =>
    api.post('/auth/reset-password', data),

  /** Public invitation accept (no auth class): anonymous callers carry the
   *  new account's password in the payload, signed-in callers send nothing
   *  extra - the default bearer header lets the backend attach this
   *  account, so the header must NOT be stripped here. */
  acceptInvitation: (data: AcceptInvitationInput): Promise<{ message: string }> =>
    api.post('/workspaces/invitations/accept', data).then(res => res.data),
};

// ============= Workspaces API =============
export const workspacesApi = {
  list: (): Promise<Workspace[]> =>
    api.get<Workspace[]>('/workspaces').then(res => res.data),

  getCurrent: (): Promise<Workspace> =>
    api.get<Workspace>('/workspaces/current').then(res => res.data),

  /** Member/account/budget counts for the current workspace's overview. */
  currentSummary: (): Promise<WorkspaceSummary> =>
    api.get<WorkspaceSummary>('/workspaces/current/summary').then(res => res.data),

  update: (data: { name: string; icon?: string | null; color?: string | null }): Promise<Workspace> =>
    api.put<Workspace>('/workspaces/current', data).then(res => res.data),

  switch: (workspaceId: number) =>
    api.post(`/workspaces/${workspaceId}/switch`).then(res => res.data),

  setDefaultBudget: (workspaceId: number, budgetId: number | null): Promise<Workspace> =>
    api.put<Workspace>(`/workspaces/${workspaceId}/default-budget`, { budget_id: budgetId }).then(res => res.data),

  create: (data: {
    name: string;
    currency_code?: string;
    currency_codes?: string[];
    icon?: string | null;
    color?: string | null;
    switch_to?: boolean;
    /** Seed the new workspace from one the caller belongs to: the source's
     *  currencies, active accounts and budgets replace the starter fixtures
     *  and currency_codes is ignored (the source's set wins). */
    copy_from_workspace_id?: number | null;
  }): Promise<Workspace> =>
    api.post<Workspace>('/workspaces', data).then(res => res.data),

  delete: (id: number): Promise<void> =>
    api.delete(`/workspaces/${id}`).then(() => undefined),
};

// ============= Workspace Members API =============
export const workspaceMembersApi = {
  list: (workspaceId: number): Promise<WorkspaceMember[]> =>
    api.get<WorkspaceMember[]>(`/workspaces/${workspaceId}/members`).then(res => res.data),

  add: (workspaceId: number, data: AddMemberRequest): Promise<AddMemberResponse> =>
    api.post<AddMemberResponse>(`/workspaces/${workspaceId}/members/add`, data).then(res => res.data),

  updateRole: (workspaceId: number, userId: number, role: string): Promise<{ message: string; user_id: number; old_role: string; new_role: string }> =>
    api.put(`/workspaces/${workspaceId}/members/${userId}/role`, { role }).then(res => res.data),

  remove: (workspaceId: number, userId: number): Promise<void> =>
    api.delete(`/workspaces/${workspaceId}/members/${userId}`).then(() => undefined),

  leave: (workspaceId: number): Promise<{ message: string }> =>
    api.post(`/workspaces/${workspaceId}/members/leave`).then(res => res.data),

  /** Body-less PUT: the member receives a password reset link by email
   *  (the admin never sets a password), answering message-only. */
  resetPassword: (workspaceId: number, userId: number): Promise<{ message: string }> =>
    api.put(`/workspaces/${workspaceId}/members/${userId}/reset-password`).then(res => res.data),

  /** Owner hands the workspace to another member (who becomes owner; the
   *  former owner lands on admin). Target is a member of the same workspace. */
  transferOwnership: (workspaceId: number, memberUserId: number): Promise<{ message: string }> =>
    api.post(`/workspaces/${workspaceId}/transfer-ownership`, { member_user_id: memberUserId }).then(res => res.data),

  reset2FA: (workspaceId: number, userId: number): Promise<{ message: string }> =>
    api.post(`/workspaces/${workspaceId}/members/${userId}/reset-2fa`).then(res => res.data),
};

// ============= Workspace Invitations API =============
export const workspaceInvitationsApi = {
  /** Pending = unaccepted, unrevoked and unexpired, newest first (owner/admin only). */
  list: (workspaceId: number): Promise<WorkspaceInvitation[]> =>
    api.get<WorkspaceInvitation[]>(`/workspaces/${workspaceId}/invitations`).then(res => res.data),

  /** Re-send a pending invitation: rotates the token (the previous link
   *  stops working) and restarts the expiry. */
  resend: (workspaceId: number, invitationId: number): Promise<{ message: string }> =>
    api.post(`/workspaces/${workspaceId}/invitations/${invitationId}/resend`).then(res => res.data),

  /** Revoke a pending invitation; the emailed link stops working at once. */
  revoke: (workspaceId: number, invitationId: number): Promise<void> =>
    api.delete(`/workspaces/${workspaceId}/invitations/${invitationId}`).then(() => undefined),
};

// ============= Workspace Member Settings API =============
/** PATCH body: only the changed page keys are sent - an absent page key
    keeps its stored sub-object; a present page key fully replaces that
    page's sub-object. GET/update responses are always the full blob. */
export interface WorkspaceSettingsPatch {
  planned?: PlannedPageSettings;
  transactions?: TransactionsPageSettings;
  transfers?: TransfersPageSettings;
  /** Full facet replace when present: send the COMPLETE section list on
      every change - an omitted entry is a saved section the user never
      touched. An empty list stores null (= the default layout). */
  home?: HomeLayoutSettings;
  /** Full facet replace when present: both view and layers always ride
      along (an omitted key resets the other to null). */
  calendar?: CalendarPageSettings;
}

export const workspaceSettingsApi = {
  /** The user's per-workspace page defaults (null facets = unset). */
  get: (): Promise<UserWorkspaceSettings> =>
    api.get<UserWorkspaceSettings>('/workspaces/member-settings').then(res => res.data),

  /** Delta update - send only the changed page keys; returns the full blob. */
  update: (data: WorkspaceSettingsPatch): Promise<UserWorkspaceSettings> =>
    api.patch<UserWorkspaceSettings>('/workspaces/member-settings', data).then(res => res.data),
};

export interface NotificationSettingsPatch {
  timezone?: string;
  remind_at?: string;
  rules?: Partial<Record<NotificationKind, NotificationRule>>;
  muted_workspace_ids?: number[];
}

/** Personal, across every workspace of the user. */
export const notificationsApi = {
  list: (): Promise<{ items: AppNotification[]; unread_count: number }> =>
    api.get('/notifications').then(res => res.data),

  unreadCount: (): Promise<number> =>
    api.get<{ unread_count: number }>('/notifications/unread-count').then(res => res.data.unread_count),

  /** Without ids everything is marked as read. */
  markRead: (ids?: number[]): Promise<void> =>
    api.post('/notifications/read', ids ? { ids } : {}).then(() => undefined),

  getSettings: (): Promise<NotificationSettings> =>
    api.get<NotificationSettings>('/notifications/settings').then(res => res.data),

  updateSettings: (data: NotificationSettingsPatch): Promise<NotificationSettings> =>
    api.patch<NotificationSettings>('/notifications/settings', data).then(res => res.data),
};
