"""Schemas for workspaces app."""

from datetime import datetime
from typing import Annotated, Literal

from django.utils.translation import gettext as _
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, field_validator

from core.schemas.auth import ValidatedEmail
from core.schemas.common import ColorKey, IconKey
from currencies.schemas import CurrencyCode


def _reject_bool_id(v):
    """bool is an int subclass: PositiveInt would smuggle a hand-rolled
    JSON ``true`` in as category id 1, silently pinning an unrelated
    category. Reject bools before the int constraints run."""
    if isinstance(v, bool):
        raise ValueError('Category ids must be integers, not booleans')
    return v


# A pinned category reference: a positive integer id (the Category pk),
# booleans rejected (see _reject_bool_id).
PositiveCategoryId = Annotated[int, BeforeValidator(_reject_bool_id), Field(gt=0)]


class WorkspaceUpdate(BaseModel):
    """Schema for updating a workspace."""

    name: str | None = Field(None, max_length=100)
    icon: IconKey | None = None
    color: ColorKey | None = None

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if v is not None and not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip() if v is not None else v


class WorkspaceOut(BaseModel):
    """Schema for workspace response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    owner_id: int | None = None
    default_budget_id: int | None = None
    icon: str | None = None
    color: str | None = None
    created_at: datetime
    user_role: str | None = None
    # Stamped by the service where computed (list, current, summary); null
    # where the calling path does not count members (create, update).
    member_count: int | None = None


class WorkspaceSummaryOut(BaseModel):
    """Counts for the current workspace's overview (D81)."""

    member_count: int
    account_count: int
    budget_count: int


class WorkspaceDefaultBudgetIn(BaseModel):
    """Request to set (or clear) the workspace's default budget."""

    budget_id: int | None = None


class WorkspaceCreate(BaseModel):
    """Schema for creating a workspace.

    ``currency_codes`` wins when present: exactly those codes are enabled
    (first = primary/Main account currency), no silent extras. When absent
    (or null), ``currency_code`` is the primary and the service silently
    enables the DEFAULT_WORKSPACE_EXTRA_CURRENCIES alongside it.

    ``switch_to`` (D83): False creates the workspace WITHOUT making it the
    user's current one - creation from the settings sheet lists it while
    the user stays where they are. Default True keeps the historical
    auto-switch for existing clients.

    ``copy_from_workspace_id`` (optional, 17.4): seed the new workspace
    with another workspace's structure instead of the starter fixtures -
    the source's enabled currencies (same order, first = primary), active
    accounts at zero balance, budgets with currency sets and categories,
    and each budget's current-period planned amounts. The caller must be
    a member of the source workspace (unknown id and non-member both
    answer 404). When present, ``currency_code``/``currency_codes`` are
    ignored (the source's set wins).
    """

    name: str = Field(..., max_length=100)
    currency_code: str = Field(default='PLN', pattern=r'^[A-Z]{3,8}$')
    currency_codes: list[CurrencyCode] | None = Field(None, min_length=1, max_length=20)
    icon: IconKey | None = None
    color: ColorKey | None = None
    switch_to: bool = True
    copy_from_workspace_id: int | None = None

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()


class WorkspaceMemberAdd(BaseModel):
    """Request to invite an email address to the workspace (D22).

    An address that already has an account is added to the workspace at
    once; an unknown address gets an email invitation instead, and the
    invitee sets their own password when accepting (no endpoint accepts
    a password for a new account chosen by anyone else).
    """

    email: ValidatedEmail
    role: str = Field(..., pattern=r'^(admin|member|viewer)$')


class WorkspaceInvitationOut(BaseModel):
    """Pending invitation row in the workspace's invitation list."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    workspace_id: int
    email: str
    role: str
    invited_by_id: int | None = None
    created_at: datetime
    expires_at: datetime


class WorkspaceInvitationAccept(BaseModel):
    """Public accept payload (no auth; the raw token is the credential).

    password is required only when the invitation's address has no
    account yet - the invitee sets their OWN initial password. It must be
    omitted when accepting while signed in (the account already exists).
    The same holds for the consent versions: a new account records the
    TOS/privacy acceptance AuthService.register records, so the new-account
    path requires both (validated against the active versions in the
    service - requiredness is path-dependent, so the fields are
    schema-optional and failures answer the domain 400); signed-in and
    existing-address accepts omit them.
    """

    token: str = Field(..., min_length=1, max_length=255)
    password: str | None = Field(None, min_length=8, max_length=255)
    full_name: str | None = Field(None, max_length=100)
    accepted_terms_version: str | None = Field(
        None, description='Version of Terms of Service accepted (new accounts only)'
    )
    accepted_privacy_version: str | None = Field(
        None, description='Version of Privacy Policy accepted (new accounts only)'
    )


class WorkspaceMemberRoleUpdate(BaseModel):
    """Request to update member's role."""

    role: str = Field(..., pattern=r'^(admin|member|viewer)$')


class WorkspaceOwnershipTransfer(BaseModel):
    """Request to transfer workspace ownership to another member (D29)."""

    member_user_id: int


class WorkspaceMemberOut(BaseModel):
    """Member information with user details returned in API responses."""

    model_config = ConfigDict(
        from_attributes=True,
        arbitrary_types_allowed=True,
    )

    id: int
    workspace_id: int
    user_id: int
    email: str
    full_name: str | None
    role: str
    is_active: bool
    created_at: datetime


# --- Member settings (personal per-workspace page defaults) ---
#
# The enum sets are the pinned wire contract and mirror the frontend option
# arrays (Planned.tsx STATUS_OPTIONS/SORT_OPTIONS/view, Transactions.tsx
# TYPE_OPTIONS/SORT_OPTIONS). They are schema-level Literals - NOT
# service-validated registry sets like fonts/languages - because they are
# stable page-intrinsic vocabularies that change only in a coordinated
# deploy; UserWorkspaceSettingsService derives its read-side allowlists
# from these same aliases via typing.get_args, so each set is written once.

PlannedStatus = Literal['all', 'pending', 'done', 'cancelled']
PlannedView = Literal['planned', 'recurring']
RangePreset = Literal['month', 'week', 'year', 'all']
PlannedOrdering = Literal['planned_date', '-planned_date', '-amount', 'amount', 'name']
TransactionsOrdering = Literal['-date', 'date', '-amount', 'amount', 'description']
TransactionsTypeValue = Literal['income', 'expense', 'adjustment']

# Calendar saved view (phase 30.2, D107): month/week/day plus the visible
# entry layers. The layers vocabulary mirrors the reports calendar
# endpoint's CalendarLayer Literal (reports/schemas.py) so the frontend
# passes the stored values straight through as the query param (the
# ChartCompareValue/PaceCompare precedent). Null = no preference: the
# page opens on Month with the endpoint's default layers.
CalendarViewValue = Literal['month', 'week', 'day']
CalendarLayerValue = Literal['transactions', 'transfers', 'planned', 'forecast']


class PlannedSettingsOut(BaseModel):
    """Planned page defaults in the GET/PATCH response.

    Every facet is required (never defaulted) so a response built from a
    dict missing a key fails loudly - the full-shape, never-partial rule.
    """

    status: PlannedStatus | None
    range: RangePreset | None
    view: PlannedView | None
    ordering: PlannedOrdering | None


class TransactionsSettingsOut(BaseModel):
    """Transactions page defaults; type is a deduped non-empty list or null."""

    range: RangePreset | None
    type: list[TransactionsTypeValue] | None
    ordering: TransactionsOrdering | None


class TransfersSettingsOut(BaseModel):
    """Transfers page defaults (range only)."""

    range: RangePreset | None


class CalendarSettingsOut(BaseModel):
    """Calendar page defaults in the GET/PATCH response (D107).

    Every facet is required (never defaulted) so a response built from a
    dict missing a key fails loudly - the full-shape, never-partial rule
    (PlannedSettingsOut precedent). Null = no preference: the page opens
    on Month with the calendar endpoint's default layers."""

    view: CalendarViewValue | None
    layers: list[CalendarLayerValue] | None


class CalendarSettingsUpdate(BaseModel):
    """PATCH body for the calendar page: full-replace semantics.

    An omitted facet resets to null. Unknown keys inside the page object
    are ignored (Pydantic default) and can never persist."""

    view: CalendarViewValue | None = None
    layers: list[CalendarLayerValue] | None = None

    @field_validator('layers', mode='before')
    @classmethod
    def normalize_layers(cls, v):
        """Dedupe preserving first occurrence; empty list (and null) ->
        null (the transactions.type idiom). Members are NOT filtered
        here: an unknown layer in a PATCH is a client bug and must 422
        from the item Literal type - silent garbage degradation is the
        READ side's job (UserWorkspaceSettingsService._layers_or_none).
        """
        if isinstance(v, list):
            try:
                deduped = list(dict.fromkeys(v))
            except TypeError:
                # Unhashable member (object/array) - return it untouched
                # so the Literal item validation rejects it with 422,
                # not 500.
                return v
            return deduped or None
        return v


# Home layout: the Dashboard section keys (the first-run checklist and the
# receipts row are attention rows, not sections). Declaration order IS the
# default display order - the service derives both its read-side allowlist
# and the merge order from it via get_args, so each key is written once. A
# widget added later joins the END of this tuple: a layout saved before it
# existed (every then-known key present) merges it in last, at its per-key
# merge visibility (UserWorkspaceSettingsService._HOME_SECTION_DEFAULT_VISIBLE).
HomeSectionKey = Literal['accounts', 'budget', 'upcoming', 'recent', 'cashflow', 'balance-trend', 'category', 'pinned']

# Chart settings (phase 21.6): optional per-widget settings stored under the
# home facet's `charts` map (widget key -> settings), keyed by the same
# HomeSectionKey Literal - a task that adds a widget key grows this map's
# allowlist automatically. The vocabularies mirror the settings menu options
# (phase 21.14: range 3/6/12 periods or months; sort/metric/top_n from the
# category widget's declared settings, 21.11) and D36's comparison options
# reuse the reports pace endpoint's query contract (PaceCompare in
# reports/api.py: previous | last_year | none) so the frontend passes the
# stored value straight through as the query param. `view` and `width`
# cover the chart-or-table toggle (D37) and the desktop half/full choice.
ChartRangeValue = Literal[3, 6, 12]
ChartViewValue = Literal['chart', 'table']
ChartSortValue = Literal['attention', 'largest', 'name']
ChartMetricValue = Literal['spent', 'share', 'left']
ChartTopNValue = Literal[5, 8, 'all']
ChartCompareValue = Literal['previous', 'last_year', 'none']
ChartScopeValue = Literal['total', 'accounts']
ChartWidthValue = Literal['half', 'full']

# Facet bounds; the settings service imports them for the read-side caps so
# the write-side 422s and the read-side garbage caps cannot drift apart.
CHART_HIDDEN_SERIES_MAX = 12
PINNED_CATEGORY_MAX = 4


class HomeSectionIn(BaseModel):
    """One Dashboard section in the saved layout: key + visibility."""

    key: HomeSectionKey
    visible: bool


class WidgetChartSettingsOut(BaseModel):
    """One widget's chart settings in the GET/PATCH response.

    Every field is required (never defaulted) so a response built from a
    dict missing a key fails loudly - the full-shape, never-partial rule
    (PlannedSettingsOut precedent). Null = no preference: the widget falls
    back to its built-in default (its D34 default currency included).
    """

    range: ChartRangeValue | None
    currency: CurrencyCode | None
    view: ChartViewValue | None
    sort: ChartSortValue | None
    metric: ChartMetricValue | None
    top_n: ChartTopNValue | None
    compare: ChartCompareValue | None
    scope: ChartScopeValue | None
    hidden_series: list[str] | None
    width: ChartWidthValue | None


class WidgetChartSettingsUpdate(BaseModel):
    """PATCH body for one widget's chart settings; every field optional.

    Null (or an omitted field) = no preference - the widget keeps its
    built-in default. Unknown keys are ignored (Pydantic default) and can
    never persist, the same page-model contract as the per-page update
    schemas. ``hidden_series`` holds the series keys toggled off through
    the chart legend (21.7); series keys are widget-specific, so there is
    no server-side vocabulary to validate them against - only the shape.
    """

    range: ChartRangeValue | None = None
    currency: CurrencyCode | None = None
    view: ChartViewValue | None = None
    sort: ChartSortValue | None = None
    metric: ChartMetricValue | None = None
    top_n: ChartTopNValue | None = None
    compare: ChartCompareValue | None = None
    scope: ChartScopeValue | None = None
    hidden_series: list[str] | None = Field(None, max_length=CHART_HIDDEN_SERIES_MAX)
    width: ChartWidthValue | None = None

    @field_validator('hidden_series', mode='before')
    @classmethod
    def normalize_hidden_series(cls, v):
        """Dedupe preserving first occurrence; empty list (and null) -> null
        (the transactions.type idiom). Members are NOT filtered here: a
        non-string series key in a PATCH is a client bug and must 422 from
        the str item type - silent garbage degradation is the READ side's
        job (UserWorkspaceSettingsService._hidden_series_or_none).
        """
        if isinstance(v, list):
            try:
                deduped = list(dict.fromkeys(v))
            except TypeError:
                # Unhashable member (object/array) - return it untouched so
                # the str item validation rejects it with 422, not 500.
                return v
            return deduped or None
        return v


class HomeSettingsOut(BaseModel):
    """Home facet in the GET/PATCH response: the user's section order or
    null for no preference (the Dashboard falls back to its built-in order
    client-side), the per-widget chart settings map or null (every widget
    keeps its built-in chart defaults), and the pinned category ids or
    null (none pinned)."""

    sections: list[HomeSectionIn] | None
    charts: dict[HomeSectionKey, WidgetChartSettingsOut] | None
    pinned_category_ids: list[int] | None


class HomeSettingsUpdate(BaseModel):
    """PATCH body for the home facet: full-replace semantics.

    ``sections`` is the complete saved order (max 20 entries); an empty
    list (and null) normalizes to null = no preference. ``charts`` maps
    widget keys to that widget's optional chart settings (unknown widget
    keys are rejected - an unknown key in a PATCH is a client bug, the
    sections precedent); ``pinned_category_ids`` holds at most
    PINNED_CATEGORY_MAX category ids. An omitted facet resets to null.
    """

    sections: list[HomeSectionIn] | None = Field(None, max_length=20)
    charts: dict[HomeSectionKey, WidgetChartSettingsUpdate] | None = None
    pinned_category_ids: list[PositiveCategoryId] | None = Field(None, max_length=PINNED_CATEGORY_MAX)

    @field_validator('sections', mode='before')
    @classmethod
    def normalize_sections(cls, v):
        """Empty list (and null) -> null, the stored no-preference shape
        (the transactions.type idiom). Unknown section keys are NOT dropped
        here: an unknown key in a PATCH is a client bug and must 422 from
        the item Literal type - silent garbage degradation is the READ
        side's job (UserWorkspaceSettingsService._sections_or_none).
        """
        if isinstance(v, list) and not v:
            return None
        return v

    @field_validator('charts', mode='before')
    @classmethod
    def normalize_charts(cls, v):
        """Empty map (and null) -> null: an empty settings map stores as no
        preference (the normalize_sections idiom). Unknown widget keys are
        NOT dropped here: an unknown key in a PATCH is a client bug and
        must 422 from the dict key Literal - silent garbage degradation is
        the READ side's job (UserWorkspaceSettingsService._charts_or_none).
        """
        if isinstance(v, dict) and not v:
            return None
        return v

    @field_validator('pinned_category_ids', mode='before')
    @classmethod
    def normalize_pinned_category_ids(cls, v):
        """Empty list (and null) -> null (no pins = no preference, the
        sections idiom). Members are NOT filtered here beyond the
        bool-rejecting PositiveCategoryId type: a non-positive id in a
        PATCH is a client bug and must 422 - silent garbage degradation is
        the READ side's job
        (UserWorkspaceSettingsService._pinned_ids_or_none).
        """
        if isinstance(v, list) and not v:
            return None
        return v


class UserWorkspaceSettingsOut(BaseModel):
    """Full member-settings response shape (GET and PATCH both return it).

    Endpoints land in task 3; task 2's service returns the equivalent dict
    and this model re-validates it as defense in depth.
    """

    version: int
    planned: PlannedSettingsOut
    transactions: TransactionsSettingsOut
    transfers: TransfersSettingsOut
    home: HomeSettingsOut
    calendar: CalendarSettingsOut


class PlannedSettingsUpdate(BaseModel):
    """PATCH body for the planned page: full-replace semantics.

    A facet omitted here resets to null (the service dumps the whole page
    model, not exclude_unset); null means "no preference" - the page falls
    back to its built-in. Unknown keys inside the page object are ignored
    (Pydantic default) and can never persist.
    """

    status: PlannedStatus | None = None
    range: RangePreset | None = None
    view: PlannedView | None = None
    ordering: PlannedOrdering | None = None


class TransactionsSettingsUpdate(BaseModel):
    """PATCH body for the transactions page: full-replace semantics."""

    range: RangePreset | None = None
    type: list[TransactionsTypeValue] | None = None
    ordering: TransactionsOrdering | None = None

    @field_validator('type', mode='before')
    @classmethod
    def normalize_type(cls, v):
        """Dedupe preserving first occurrence; empty list (and null) -> null.

        Deliberately does NOT drop unknown literals: an unknown value in a
        PATCH is a client bug and must 422 from the item Literal type.
        Silent garbage degradation is the READ side's job
        (UserWorkspaceSettingsService._types_or_none).
        """
        if isinstance(v, list):
            try:
                deduped = list(dict.fromkeys(v))
            except TypeError:
                # Unhashable member (object/array) - return it untouched so
                # the Literal item validation rejects it with 422, not 500.
                return v
            return deduped or None
        return v


class TransfersSettingsUpdate(BaseModel):
    """PATCH body for the transfers page: full-replace semantics."""

    range: RangePreset | None = None


class UserWorkspaceSettingsUpdate(BaseModel):
    """PATCH body: only the page keys being changed.

    Page-level exclude_unset via model_fields_set: an absent page key is
    untouched; a PRESENT page key replaces that page's whole sub-object
    (facets omitted inside it reset to null - each page model's own dump
    carries explicit None for them); an explicit null page value is a
    defensive no-op the client never sends.
    """

    planned: PlannedSettingsUpdate | None = None
    transactions: TransactionsSettingsUpdate | None = None
    transfers: TransfersSettingsUpdate | None = None
    home: HomeSettingsUpdate | None = None
    calendar: CalendarSettingsUpdate | None = None
