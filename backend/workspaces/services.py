"""Business logic for the workspaces app."""

import re
from collections.abc import Callable
from datetime import timedelta
from decimal import Decimal
from typing import get_args

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction as db_transaction
from django.db.models import Count
from django.utils import timezone
from django.utils.translation import gettext as _

from accounts.models import Account, AccountType
from budgeting.models import Budget, BudgetCurrency, Cadence, CategoryBudget, Period
from categories.models import Category
from common.email import EmailService
from common.exceptions import ValidationError
from core.legal import get_privacy, get_terms
from currencies.exceptions import UnknownCurrencyError
from currencies.models import Currency
from currencies.services import CurrencyCatalogService
from users.models import ConsentType
from workspaces.demo_fixtures import create_demo_fixtures, create_starter_fixtures
from workspaces.exceptions import (
    WorkspaceInvitationAccountExistsError,
    WorkspaceInvitationConsentRequiredError,
    WorkspaceInvitationEmailMismatchError,
    WorkspaceInvitationInvalidError,
    WorkspaceInvitationNotFoundError,
    WorkspaceInvitationNotPendingError,
    WorkspaceInvitationPasswordRequiredError,
    WorkspaceInvitationPrivacyVersionInvalidError,
    WorkspaceInvitationTermsVersionInvalidError,
    WorkspaceMemberAdminInsufficientError,
    WorkspaceMemberAlreadyExistsError,
    WorkspaceMemberCannotChangeOwnRoleError,
    WorkspaceMemberCannotRemoveSelfError,
    WorkspaceMemberCannotResetOwnPasswordError,
    WorkspaceMemberLimitReachedError,
    WorkspaceMemberNotFoundError,
    WorkspaceNotFoundError,
    WorkspaceOwnerCannotLeaveError,
    WorkspaceOwnerPasswordResetError,
    WorkspaceOwnerRemoveError,
    WorkspaceOwnerRoleChangeError,
    WorkspacePermissionDeniedError,
    WorkspaceTransferToCurrentOwnerError,
)
from workspaces.models import (
    Role,
    UserWorkspaceSettings,
    Workspace,
    WorkspaceInvitation,
    WorkspaceMember,
)
from workspaces.schemas import (
    CHART_HIDDEN_SERIES_MAX,
    PINNED_CATEGORY_MAX,
    CalendarLayerValue,
    CalendarViewValue,
    ChartCompareValue,
    ChartMetricValue,
    ChartRangeValue,
    ChartScopeValue,
    ChartSortValue,
    ChartTopNValue,
    ChartViewValue,
    ChartWidthValue,
    HomeSectionKey,
    PlannedOrdering,
    PlannedStatus,
    PlannedView,
    RangePreset,
    TransactionsOrdering,
    TransactionsTypeValue,
    UserWorkspaceSettingsUpdate,
    WorkspaceInvitationOut,
    WorkspaceMemberOut,
    WorkspaceOut,
    WorkspaceSummaryOut,
)

User = get_user_model()

# Silently enabled next to the primary currency on workspace creation
# (registration, in-app create, account reset). Explicit `currency_codes`
# lists bypass these defaults entirely.
DEFAULT_WORKSPACE_EXTRA_CURRENCIES: tuple[str, ...] = ('EUR', 'USD')

# Days an invitation link stays consumable. The email copy states
# the same window - keep the templates in sync when this changes.
INVITATION_EXPIRY_DAYS = 7


class WorkspaceService:
    @staticmethod
    def _resolve_copy_source(user, copy_from_workspace_id: int) -> Workspace:
        """Source workspace for a copy-create; the caller must be a member.

        An unknown id and a workspace the user is not a member of answer
        the same WorkspaceNotFoundError - a foreign workspace is
        indistinguishable from a missing one (no cross-workspace leak).
        """
        member = (
            WorkspaceMember.objects.filter(workspace_id=copy_from_workspace_id, user_id=user.id)
            .select_related('workspace')
            .first()
        )
        if not member:
            raise WorkspaceNotFoundError()
        return member.workspace

    @staticmethod
    def _copy_from_workspace(user, source: Workspace, workspace: Workspace) -> None:
        """Seed a freshly created workspace with the source's structure.

        Enables the source's currencies in the source's stored order
        (first = primary), replicating workspace-owned custom currency
        rows first - they are invisible outside their own workspace.
        Then copies, in order: active accounts with ZERO opening balances
        (names, types, appearance, display order, per-currency default
        flags), every budget with its ordered currency set and all its
        categories, and each budget's current period (the one covering
        today, else its newest) with that period's planned amounts.

        Never copied: money records (transactions, transfers, planned
        items, recurring rules), tags, bookmarks, favorites, members.
        The source's per-workspace unique names cannot collide in the
        empty target. Runs inside create_workspace's atomic block - no
        decorator of its own.
        """
        currency_by_code: dict[str, Currency] = {}
        for row in CurrencyCatalogService.list_enabled_rows(source.id):
            source_currency = row.currency
            if source_currency.workspace_id is not None:
                Currency.objects.get_or_create(
                    workspace_id=workspace.id,
                    code=source_currency.code,
                    defaults={
                        'name': source_currency.name,
                        'symbol': source_currency.symbol,
                        'decimals': source_currency.decimals,
                        'is_custom': True,
                    },
                )
            currency_by_code[source_currency.code] = CurrencyCatalogService.enable(
                user, workspace.id, source_currency.code
            )

        # Accounts: active ones only, balances zeroed - the copy is a
        # structure seed, not a balance migration.
        source_accounts = (
            Account.objects.for_workspace(source.id)
            .filter(is_archived=False)
            .select_related('currency')
            .order_by('display_order', 'name', 'id')
        )
        for account in source_accounts:
            Account.objects.create(
                workspace=workspace,
                name=account.name,
                type=account.type,
                currency=currency_by_code[account.currency.code],
                opening_balance=Decimal('0.00'),
                is_default_for_currency=account.is_default_for_currency,
                display_order=account.display_order,
                color=account.color,
                icon=account.icon,
                created_by=user,
                updated_by=user,
            )

        budget_pairs: list[tuple[Budget, Budget]] = []
        category_by_source_id: dict[int, Category] = {}
        source_budgets = (
            Budget.objects.for_workspace(source.id)
            .prefetch_related('currencies__currency', 'categories')
            .order_by('display_order', 'name', 'id')
        )
        for source_budget in source_budgets:
            new_budget = Budget.objects.create(
                workspace=workspace,
                name=source_budget.name,
                description=source_budget.description,
                color=source_budget.color,
                icon=source_budget.icon,
                is_active=source_budget.is_active,
                display_order=source_budget.display_order,
                cadence=source_budget.cadence,
                cadence_weeks=source_budget.cadence_weeks,
                cadence_anchor=source_budget.cadence_anchor,
                month_start_day=source_budget.month_start_day,
                created_by=user,
                updated_by=user,
            )
            BudgetCurrency.objects.bulk_create(
                [
                    BudgetCurrency(
                        budget=new_budget,
                        currency=currency_by_code[bc.currency.code],
                        position=bc.position,
                    )
                    for bc in source_budget.currencies.all()
                ]
            )
            for source_category in source_budget.categories.all():
                new_category = Category.objects.create(
                    workspace=workspace,
                    budget=new_budget,
                    name=source_category.name,
                    is_archived=source_category.is_archived,
                    color=source_category.color,
                    icon=source_category.icon,
                    display_order=source_category.display_order,
                    created_by=user,
                    updated_by=user,
                )
                category_by_source_id[source_category.id] = new_category
            budget_pairs.append((source_budget, new_budget))

        # Periods: per budget the one covering today, else its newest
        # (unique (budget, start_date) keeps "newest" deterministic). A
        # budget with no periods yet contributes none. All source periods
        # in one query, grouped newest-first.
        source_budget_ids = [source_budget.id for source_budget, _ in budget_pairs]
        periods_by_budget: dict[int, list[Period]] = {}
        if source_budget_ids:
            for period in Period.objects.filter(budget_id__in=source_budget_ids).order_by('-start_date'):
                periods_by_budget.setdefault(period.budget_id, []).append(period)

        today = timezone.now().date()
        chosen: list[tuple[Period, Budget]] = []
        for source_budget, new_budget in budget_pairs:
            periods = periods_by_budget.get(source_budget.id, [])
            source_period = next(
                (p for p in periods if p.start_date <= today <= p.end_date),
                periods[0] if periods else None,
            )
            if source_period is not None:
                chosen.append((source_period, new_budget))

        # Planned amounts of the chosen periods, one query for the lot.
        plans_by_period: dict[int, list[CategoryBudget]] = {}
        chosen_period_ids = [source_period.id for source_period, _ in chosen]
        if chosen_period_ids:
            for plan in CategoryBudget.objects.filter(period_id__in=chosen_period_ids).select_related('currency'):
                plans_by_period.setdefault(plan.period_id, []).append(plan)

        for source_period, new_budget in chosen:
            new_period = Period.objects.create(
                budget=new_budget,
                workspace_id=workspace.id,
                name=source_period.name,
                start_date=source_period.start_date,
                end_date=source_period.end_date,
                is_custom=source_period.is_custom,
                created_by=user,
                updated_by=user,
            )
            CategoryBudget.objects.bulk_create(
                [
                    CategoryBudget(
                        period=new_period,
                        workspace_id=workspace.id,
                        category_id=category_by_source_id[plan.category_id].id,
                        currency_id=currency_by_code[plan.currency.code].id,
                        amount=plan.amount,
                        created_by=user,
                        updated_by=user,
                    )
                    for plan in plans_by_period.get(source_period.id, [])
                ]
            )

    @staticmethod
    @db_transaction.atomic
    def create_workspace(
        user,
        name: str,
        currency_code: str = 'PLN',
        create_demo: bool = False,
        currency_codes: list[str] | None = None,
        icon: str | None = None,
        color: str | None = None,
        switch_to: bool = True,
        copy_from_workspace_id: int | None = None,
    ) -> Workspace:
        """
        Creates a workspace with full initial setup:
        - WorkspaceMember (owner role)
        - Enabled catalog currencies: exactly ``currency_codes`` when given
          (first = primary/Main account currency, no extras added), otherwise
          ``currency_code`` plus DEFAULT_WORKSPACE_EXTRA_CURRENCIES (deduped)
        - Default "Main" account (in the primary currency)
        - Default "General" budget with a BudgetCurrency set of [primary]
          + starter categories + current period
        - Opt-in sample data when ``create_demo`` is True
        - Sets user.current_workspace to the new workspace, except when
          ``switch_to`` is False: creation without leaving the
          current workspace
        - ``icon``/``color`` are registry appearance keys (schema-validated)
          stored verbatim on the row; null = no appearance set

        With ``copy_from_workspace_id`` the starter fixtures (Main
        account, General budget, starter categories) are replaced by the
        source workspace's structure: its enabled currencies in the
        source's order (first = primary, custom rows replicated), active
        accounts at zero balance, budgets with currency sets and
        categories, and each budget's current-period planned amounts. The
        caller must be a member of the source workspace - unknown id and
        non-member both raise WorkspaceNotFoundError (no cross-workspace
        leak). No money records or members are copied. The copy takes
        precedence over ``create_demo``, and ``currency_code``/
        ``currency_codes`` are ignored (the source's set wins).

        An unknown code inside an explicit ``currency_codes`` list raises
        UnknownCurrencyError (explicit choices are respected strictly). An
        unknown DEFAULT extra is skipped silently: defaults are a convenience,
        never a precondition for workspace creation.
        """
        copy_source = None
        if copy_from_workspace_id is not None:
            copy_source = WorkspaceService._resolve_copy_source(user, copy_from_workspace_id)

        workspace = Workspace.objects.create(name=name, owner=user, icon=icon, color=color)
        WorkspaceMember.objects.create(workspace=workspace, user=user, role=Role.OWNER)

        if copy_source is not None:
            WorkspaceService._copy_from_workspace(user, copy_source, workspace)
        else:
            # Explicit list wins and is used verbatim (deduped, first = primary).
            # The schema enforces min_length=1; the truthiness check also shields
            # direct service callers from an empty list (falls back to the
            # single-code path instead of IndexError).
            if currency_codes:
                codes = list(dict.fromkeys(currency_codes))
                strict = True
            else:
                codes = list(dict.fromkeys([currency_code, *DEFAULT_WORKSPACE_EXTRA_CURRENCIES]))
                strict = False

            # Sequential enables append at max+1, so codes[0] (the primary)
            # lands at position 0 - list_enabled's first entry, the default
            # in every currency dropdown.
            primary_currency = CurrencyCatalogService.enable(user, workspace.id, codes[0])
            for code in codes[1:]:
                if strict:
                    CurrencyCatalogService.enable(user, workspace.id, code)
                else:
                    try:
                        CurrencyCatalogService.enable(user, workspace.id, code)
                    except UnknownCurrencyError:
                        # Best-effort silent extras (EUR/USD are seeded globals;
                        # this branch is pure defense against a partial catalog)
                        # must never block workspace creation.
                        continue

            Account.objects.create(
                workspace=workspace,
                name='Main',
                type=AccountType.BANK,
                currency=primary_currency,
                is_default_for_currency=True,
                created_by=user,
                updated_by=user,
            )
            budget = Budget.objects.create(
                workspace=workspace,
                name='General',
                cadence=Cadence.MONTHLY,
                created_by=user,
                updated_by=user,
            )
            BudgetCurrency.objects.create(
                budget=budget,
                currency=primary_currency,
                position=0,
            )

            if create_demo:
                create_demo_fixtures(workspace_id=workspace.id, user_id=user.id)
            else:
                # A fresh workspace is empty but usable: starter categories + current period.
                create_starter_fixtures(workspace_id=workspace.id, user_id=user.id)

        if switch_to:
            user.current_workspace = workspace
            user.save(update_fields=['current_workspace'])

        return workspace

    @staticmethod
    def _to_response(workspace: Workspace, role: str, member_count: int | None = None) -> WorkspaceOut:
        """Build a WorkspaceOut with user_role (and optional member_count) populated."""
        ws = WorkspaceOut.model_validate(workspace)
        return ws.model_copy(update={'user_role': role, 'member_count': member_count})

    @staticmethod
    def _member_counts_by_workspace(workspace_ids: list[int]) -> dict[int, int]:
        """Member counts for many workspaces in ONE grouped query.

        Values used by ``list_for_user`` so the list response never pays
        one ``.count()`` per workspace. The explicit ``order_by`` keeps the
        GROUP BY pinned to ``workspace_id`` (a Meta ordering would append
        its columns to the GROUP BY and split every row into its own group).
        """
        rows = (
            WorkspaceMember.objects.filter(workspace_id__in=workspace_ids)
            .values('workspace_id')
            .annotate(total=Count('id'))
            .order_by('workspace_id')
        )
        return {row['workspace_id']: row['total'] for row in rows}

    @staticmethod
    def list_for_user(user) -> list[WorkspaceOut]:
        """List all workspaces the user has access to, with their role in each."""
        memberships = WorkspaceMember.objects.filter(user_id=user.id).select_related('workspace')
        member_counts = WorkspaceService._member_counts_by_workspace([m.workspace_id for m in memberships])
        return [
            WorkspaceService._to_response(m.workspace, m.role, member_counts.get(m.workspace_id)) for m in memberships
        ]

    @staticmethod
    def get_current(user) -> WorkspaceOut:
        """Get the user's current workspace with their role.

        Membership is normally already verified by WorkspaceJWTAuth; the
        ``filter().first()`` + ``None`` check here is defense-in-depth for
        callers that bypass the API layer (management commands, tests).
        """
        workspace_id = user.current_workspace_id
        member = (
            WorkspaceMember.objects.select_related('workspace').filter(workspace_id=workspace_id, user=user).first()
        )
        if not member:
            raise WorkspaceNotFoundError()
        member_count = WorkspaceMember.objects.filter(workspace_id=workspace_id).count()
        return WorkspaceService._to_response(member.workspace, member.role, member_count)

    @staticmethod
    def get_current_summary(user) -> WorkspaceSummaryOut:
        """Counts for the current workspace's overview.

        Membership is normally already verified by WorkspaceJWTAuth; the
        ``filter().first()`` + ``None`` check is defense-in-depth, mirroring
        get_current. One aggregate query each: all members, non-archived
        accounts, active budgets.
        """
        workspace_id = user.current_workspace_id
        member = WorkspaceMember.objects.filter(workspace_id=workspace_id, user=user).first()
        if not member:
            raise WorkspaceNotFoundError()
        member_count = WorkspaceMember.objects.filter(workspace_id=workspace_id).count()
        account_count = Account.objects.for_workspace(workspace_id).filter(is_archived=False).count()
        budget_count = Budget.objects.for_workspace(workspace_id).filter(is_active=True).count()
        return WorkspaceSummaryOut(
            member_count=member_count,
            account_count=account_count,
            budget_count=budget_count,
        )

    @staticmethod
    @db_transaction.atomic
    def update(workspace_id: int, data, user_role: str) -> WorkspaceOut:
        """Update the workspace name and/or appearance (icon, color).

        Caller is responsible for role authorization. ``user_role`` is the
        validated role of the acting user, threaded through so the response
        can include ``user_role`` without re-querying. Partial update by key
        presence: an omitted key is untouched; an explicit null clears an
        appearance key, while name (no null state) is only assigned when
        non-null. Only touched keys join the save's update_fields.
        """
        workspace = Workspace.objects.filter(id=workspace_id).first()
        if not workspace:
            raise WorkspaceNotFoundError()
        update_data = data.model_dump(exclude_unset=True)
        update_fields = []
        if update_data.get('name') is not None:
            workspace.name = update_data['name']
            update_fields.append('name')
        for field in ('icon', 'color'):
            if field in update_data:
                setattr(workspace, field, update_data[field])
                update_fields.append(field)
        if update_fields:
            workspace.save(update_fields=update_fields)
        return WorkspaceService._to_response(workspace, user_role)

    @staticmethod
    @db_transaction.atomic
    def set_default_budget(workspace_id: int, budget_id: int | None, user_role: str) -> WorkspaceOut:
        """Set (or clear with None) the workspace's default budget.

        Caller is responsible for role authorization. The budget must belong
        to the workspace and be active. The budget row is locked before it is
        validated: the archive path holds the same lock from its write until
        commit and then clears the pointer conditionally, so the two cannot
        interleave validate-then-write - either the pointer write commits
        first and the conditional clear removes it, or the locked read
        already sees an archived budget and rejects. Both paths take the
        budget lock before the workspace row, one uniform order.
        """
        workspace = Workspace.objects.filter(id=workspace_id).first()
        if not workspace:
            raise WorkspaceNotFoundError()
        budget = None
        if budget_id is not None:
            try:
                budget = Budget.objects.select_for_update().get(id=budget_id, workspace_id=workspace_id, is_active=True)
            except Budget.DoesNotExist:
                raise ValidationError(_('Budget not found in this workspace'))
        workspace.default_budget = budget
        workspace.save(update_fields=['default_budget'])
        return WorkspaceService._to_response(workspace, user_role)

    @staticmethod
    def switch_workspace(user, workspace_id: int) -> dict:
        """Switch the user's current workspace.

        Raises WorkspaceNotFoundError if the user is not a member of the target.
        """
        member = WorkspaceMember.objects.filter(
            workspace_id=workspace_id,
            user_id=user.id,
        ).first()
        if not member:
            raise WorkspaceNotFoundError()
        user.current_workspace_id = workspace_id
        user.save(update_fields=['current_workspace'])
        return {'message': _('Workspace switched successfully'), 'workspace_id': workspace_id}

    @staticmethod
    def delete_workspace(user, workspace_id: int) -> None:
        """
        Deletes workspace and all its data.
        Switches current_workspace for ALL users who had this as their active workspace.
        Users with no other workspace will have current_workspace set to None.
        """
        from common.services.base import delete_workspace_financial_records
        from users.models import User as UserModel

        with db_transaction.atomic():
            try:
                workspace = Workspace.objects.select_for_update().get(id=workspace_id)
            except Workspace.DoesNotExist:
                raise WorkspaceNotFoundError()

            membership = WorkspaceMember.objects.filter(user=user, workspace=workspace).select_for_update().first()
            if not membership or membership.role != Role.OWNER:
                raise WorkspacePermissionDeniedError()
            affected_user_ids = list(
                UserModel.objects.filter(current_workspace_id=workspace_id)
                .exclude(id=user.id)
                .values_list('id', flat=True)
            )
            all_affected_ids = affected_user_ids + [user.id]

            list(UserModel.objects.filter(id__in=all_affected_ids).select_for_update())

            affected_users = list(UserModel.objects.filter(id__in=affected_user_ids))

            memberships = (
                WorkspaceMember.objects.filter(user_id__in=all_affected_ids)
                .exclude(workspace_id=workspace_id)
                .order_by('-updated_at')
                .values_list('user_id', 'workspace_id')
            )
            next_ws_map: dict[int, int] = {}
            for uid, wid in memberships:
                if uid not in next_ws_map:
                    next_ws_map[uid] = wid

            workspace_name = workspace.name
            deleter_name = user.full_name or user.email

            email_recipients = [(au.email, au.full_name or au.email) for au in affected_users]

            delete_workspace_financial_records(workspace_id)

            workspace.delete()

            user.current_workspace_id = next_ws_map.get(user.id)
            user.save(update_fields=['current_workspace'])

            for affected_user in affected_users:
                affected_user.current_workspace_id = next_ws_map.get(affected_user.id)

            UserModel.objects.bulk_update(affected_users, ['current_workspace'])

        for au_email, au_name in email_recipients:
            WorkspaceService._send_workspace_deleted_email(au_email, au_name, workspace_name, deleter_name)

    @staticmethod
    def _send_workspace_deleted_email(email, user_name, workspace_name, deleter_name):
        EmailService.send_email(
            to=email,
            subject=f'{workspace_name} was deleted - Owlgarth Finances',
            template_name='email/workspace_deleted',
            context={
                'user_name': user_name,
                'workspace_name': workspace_name,
                'deleter_name': deleter_name,
            },
        )


class WorkspaceMemberService:
    @staticmethod
    def validate_access(workspace_id: int, user) -> Workspace:
        """Validate that the workspace exists and the user is a member of it."""
        workspace = Workspace.objects.filter(id=workspace_id).first()
        if not workspace:
            raise WorkspaceNotFoundError()

        member = WorkspaceMember.objects.filter(
            workspace_id=workspace_id,
            user=user,
        ).first()
        if not member:
            raise WorkspaceNotFoundError()

        return workspace

    @staticmethod
    def list_members(workspace_id: int) -> list[WorkspaceMemberOut]:
        """List all members of a workspace, ordered by role desc then email."""
        members = (
            WorkspaceMember.objects.filter(workspace_id=workspace_id)
            .select_related('user')
            .order_by('-role', 'user__email')
        )
        return [
            WorkspaceMemberOut(
                id=member.id,
                workspace_id=member.workspace_id,
                user_id=member.user_id,
                email=member.user.email,
                full_name=member.user.full_name,
                role=member.role,
                is_active=member.user.is_active,
                created_at=member.created_at,
            )
            for member in members
        ]

    @staticmethod
    def add_member(user, workspace_id: int, data) -> dict:
        """
        Invite an email address to the workspace.

        One response shape for both branches - the new-vs-existing split
        stays server-side and only picks which email goes out
        (anti-enumeration):
        - Address already registered: added to the workspace at once,
          existing-user email.
        - Unknown address: a WorkspaceInvitation is created and the
          invitee joins by accepting the emailed link with their own
          password (no account or member row exists until then).

        Raises domain exceptions on error.
        """
        admin_name = user.full_name or user.email
        invitation = None
        raw_token = None

        with db_transaction.atomic():
            workspace = Workspace.objects.select_for_update().get(id=workspace_id)

            current_member_count = WorkspaceMember.objects.filter(workspace_id=workspace_id).count()
            if current_member_count >= settings.WORKSPACE_MAX_MEMBERS:
                raise WorkspaceMemberLimitReachedError()

            existing_user = User.objects.filter(email=data.email).first()

            if existing_user:
                existing_member = WorkspaceMember.objects.filter(
                    workspace_id=workspace_id,
                    user_id=existing_user.id,
                ).first()

                if existing_member:
                    raise WorkspaceMemberAlreadyExistsError()

                WorkspaceMember.objects.create(
                    workspace_id=workspace_id,
                    user_id=existing_user.id,
                    role=data.role,
                )

                if existing_user.current_workspace_id is None:
                    existing_user.current_workspace_id = workspace_id
                    existing_user.save(update_fields=['current_workspace'])
            else:
                invitation, raw_token = WorkspaceInvitationService.create(
                    admin_user=user, workspace=workspace, email=data.email, role=data.role
                )

        # Emails sent AFTER the transaction commits (Pattern B, AGENTS.md "Email Patterns").
        # The response must not reveal existing-vs-new (anti-enumeration); the two
        # invitation emails still differentiate privately.
        if invitation is not None:
            WorkspaceInvitationService._send_invitation_email(invitation, workspace, raw_token, admin_name)
        else:
            WorkspaceMemberService._send_existing_user_email(existing_user, workspace, admin_name, data.role)

        return {'message': _('Invitation sent to %(email)s') % {'email': data.email}}

    @staticmethod
    def leave(user, workspace_id: int) -> dict:
        """
        Leave the workspace (remove yourself).

        Business rules:
        - Owner cannot leave (must transfer ownership first)
        - Auto-switches current_workspace if needed
        """
        workspace_name = Workspace.objects.get(id=workspace_id).name
        leaver_name = user.full_name or user.email

        admins = list(
            User.objects.filter(
                workspace_memberships__workspace_id=workspace_id,
                workspace_memberships__role__in=[Role.OWNER, Role.ADMIN],
            ).exclude(id=user.id)
        )

        admin_recipients = [(admin.email, admin.full_name or admin.email) for admin in admins]

        with db_transaction.atomic():
            member = (
                WorkspaceMember.objects.select_for_update().filter(workspace_id=workspace_id, user_id=user.id).first()
            )
            if not member:
                raise WorkspaceMemberNotFoundError()

            if member.role == Role.OWNER:
                raise WorkspaceOwnerCannotLeaveError()

            member.delete()

            if user.current_workspace_id == workspace_id:
                next_workspace = (
                    Workspace.objects.filter(members__user=user).exclude(id=workspace_id).order_by('-id').first()
                )
                user.current_workspace = next_workspace
                user.save(update_fields=['current_workspace'])

        for admin_email, admin_name in admin_recipients:
            WorkspaceMemberService._send_member_left_email(admin_email, admin_name, leaver_name, workspace_name)

        return {'message': _('Successfully left workspace')}

    ASSIGNABLE_ROLES = (Role.ADMIN, Role.MEMBER, Role.VIEWER)

    @staticmethod
    def update_role(user, workspace_id: int, member_user_id: int, new_role: str, current_role: str) -> dict:
        """
        Update a member's role in the workspace.

        Business rules:
        - Cannot change owner role (only one owner per workspace)
        - Admin cannot change other admins or owner
        - Cannot change your own role
        """
        if new_role not in WorkspaceMemberService.ASSIGNABLE_ROLES:
            raise ValidationError(
                _('Cannot assign role: %(role)s. Allowed: %(allowed)s')
                % {'role': new_role, 'allowed': ', '.join(WorkspaceMemberService.ASSIGNABLE_ROLES)}
            )

        with db_transaction.atomic():
            member = (
                WorkspaceMember.objects.select_for_update()
                .select_related('workspace', 'user')
                .filter(
                    workspace_id=workspace_id,
                    user_id=member_user_id,
                )
                .first()
            )

            if not member:
                raise WorkspaceMemberNotFoundError()

            # Both values derive from the locked member: a nonexistent
            # workspace or user id matches no member row, so the 404 above
            # covers them (no bare gets raising DoesNotExist -> 500).
            workspace_name = member.workspace.name
            target_user = member.user

            if member_user_id == user.id:
                raise WorkspaceMemberCannotChangeOwnRoleError()

            if member.role == Role.OWNER:
                raise WorkspaceOwnerRoleChangeError()

            if current_role == Role.ADMIN and member.role == Role.ADMIN:
                raise WorkspaceMemberAdminInsufficientError(_('change role of'))

            old_role = member.role
            member.role = new_role
            member.save()

        target_email = target_user.email
        target_name = target_user.full_name or target_user.email
        admin_name = user.full_name or user.email

        WorkspaceMemberService._send_role_changed_email(
            target_email, target_name, workspace_name, old_role, new_role, admin_name
        )

        return {
            'message': _('Role updated successfully'),
            'user_id': member_user_id,
            'old_role': old_role,
            'new_role': new_role,
        }

    @staticmethod
    def remove_member(user, workspace_id: int, member_user_id: int, current_role: str) -> None:
        """
        Remove a member from the workspace.

        Business rules:
        - Cannot remove owner
        - Admin cannot remove other admins
        - Cannot remove yourself (use leave endpoint instead)
        """
        removed_user = User.objects.filter(id=member_user_id).first()
        workspace_name = Workspace.objects.get(id=workspace_id).name
        admin_name = user.full_name or user.email

        with db_transaction.atomic():
            member = (
                WorkspaceMember.objects.select_for_update()
                .filter(
                    workspace_id=workspace_id,
                    user_id=member_user_id,
                )
                .first()
            )

            if not member:
                raise WorkspaceMemberNotFoundError()

            if member_user_id == user.id:
                raise WorkspaceMemberCannotRemoveSelfError()

            if member.role == Role.OWNER:
                raise WorkspaceOwnerRemoveError()

            if current_role == Role.ADMIN and member.role == Role.ADMIN:
                raise WorkspaceMemberAdminInsufficientError(_('remove'))

            member.delete()

            if removed_user and removed_user.current_workspace_id == workspace_id:
                next_workspace = Workspace.objects.filter(members__user=removed_user).order_by('-id').first()
                removed_user.current_workspace = next_workspace
                removed_user.save(update_fields=['current_workspace'])

        if removed_user:
            WorkspaceMemberService._send_member_removed_email(
                removed_user.email, removed_user.full_name or removed_user.email, workspace_name, admin_name
            )

    @staticmethod
    def reset_password(user, workspace_id: int, target_user_id: int, current_role: str) -> dict:
        """
        Send a workspace member a password reset link (admin action).

        The admin never sets a password: the member sets their own through
        the emailed single-use link (the forgot-password token flow). The
        reset email itself is the notification that an admin requested it.

        Security rules (WHO may trigger the link):
        - Owner can trigger for: admin, member, viewer
        - Admin can trigger for: member, viewer only (NOT other admins)
        - Cannot trigger for yourself (use change password feature instead)
        - Cannot trigger for the owner
        """
        target_member = WorkspaceMember.objects.filter(
            workspace_id=workspace_id,
            user_id=target_user_id,
        ).first()

        if not target_member:
            raise WorkspaceMemberNotFoundError()

        if target_user_id == user.id:
            raise WorkspaceMemberCannotResetOwnPasswordError()

        if target_member.role == Role.OWNER:
            raise WorkspaceOwnerPasswordResetError()

        if current_role == Role.ADMIN and target_member.role == Role.ADMIN:
            raise WorkspaceMemberAdminInsufficientError(_('reset password of'))

        target_user = User.objects.filter(id=target_user_id).first()
        if not target_user:
            raise WorkspaceMemberNotFoundError()

        from users.services import UserService

        UserService.send_admin_password_reset_email(target_user)

        return {'message': _('Password reset link sent to %(email)s') % {'email': target_user.email}}

    @staticmethod
    def transfer_ownership(user, workspace_id: int, member_user_id: int) -> dict:
        """
        Transfer workspace ownership to another member.

        Business rules:
        - Only the current owner can transfer
        - The target must be a member of the same workspace (anything else
          is a 404, indistinguishable from an unknown id)
        - Cannot transfer to the current owner (the no-op case fails as a
          non-transfer, not a silent success)

        One transaction re-points Workspace.owner and swaps the two
        membership roles; the former owner lands on admin, which unlocks
        leave and account deletion for them. Both notification emails go
        out after the commit (Pattern B).
        """
        with db_transaction.atomic():
            try:
                workspace = Workspace.objects.select_for_update().get(id=workspace_id)
            except Workspace.DoesNotExist:
                raise WorkspaceNotFoundError()

            # Both member rows in one locked read, id-ascending, so a
            # concurrent transfer can never deadlock on opposite lock orders.
            locked_members = list(
                WorkspaceMember.objects.select_for_update()
                .select_related('user')
                .filter(workspace_id=workspace_id, user_id__in=[user.id, member_user_id])
                .order_by('id')
            )
            member_by_user_id = {member.user_id: member for member in locked_members}

            owner_membership = member_by_user_id.get(user.id)
            if not owner_membership or owner_membership.role != Role.OWNER:
                raise WorkspacePermissionDeniedError()

            target_member = member_by_user_id.get(member_user_id)
            if not target_member:
                raise WorkspaceMemberNotFoundError()

            if target_member.role == Role.OWNER:
                raise WorkspaceTransferToCurrentOwnerError()

            new_owner = target_member.user
            workspace_name = workspace.name

            target_member.role = Role.OWNER
            target_member.save()
            owner_membership.role = Role.ADMIN
            owner_membership.save()
            workspace.owner = new_owner
            workspace.save(update_fields=['owner'])

        former_owner_name = user.full_name or user.email
        new_owner_name = new_owner.full_name or new_owner.email

        WorkspaceMemberService._send_ownership_new_owner_email(
            new_owner.email, new_owner_name, workspace_name, former_owner_name
        )
        WorkspaceMemberService._send_ownership_former_owner_email(
            user.email, former_owner_name, workspace_name, new_owner_name
        )

        return {
            'message': _('Ownership transferred successfully'),
            'user_id': member_user_id,
            'former_owner_id': user.id,
        }

    @staticmethod
    def _send_existing_user_email(existing_user, workspace, admin_name, role):
        EmailService.send_email(
            to=existing_user.email,
            subject=f'You were added to {workspace.name} - Owlgarth Finances',
            template_name='email/workspace_invitation_existing',
            context={
                'user_name': existing_user.full_name or existing_user.email,
                'workspace_name': workspace.name,
                'admin_name': admin_name,
                'role': role,
            },
        )

    @staticmethod
    def _send_member_removed_email(email, user_name, workspace_name, admin_name):
        EmailService.send_email(
            to=email,
            subject=f'You were removed from {workspace_name} - Owlgarth Finances',
            template_name='email/member_removed',
            context={
                'user_name': user_name,
                'workspace_name': workspace_name,
                'admin_name': admin_name,
            },
        )

    @staticmethod
    def _send_member_left_email(email, user_name, leaver_name, workspace_name):
        EmailService.send_email(
            to=email,
            subject=f'{leaver_name} left {workspace_name} - Owlgarth Finances',
            template_name='email/member_left',
            context={
                'user_name': user_name,
                'leaver_name': leaver_name,
                'workspace_name': workspace_name,
            },
        )

    @staticmethod
    def _send_role_changed_email(email, user_name, workspace_name, old_role, new_role, admin_name):
        EmailService.send_email(
            to=email,
            subject=f'Your role was changed in {workspace_name} - Owlgarth Finances',
            template_name='email/role_changed',
            context={
                'user_name': user_name,
                'workspace_name': workspace_name,
                'old_role': old_role,
                'new_role': new_role,
                'admin_name': admin_name,
            },
        )

    @staticmethod
    def _send_ownership_new_owner_email(email, user_name, workspace_name, former_owner_name):
        EmailService.send_email(
            to=email,
            subject=f'You are now the owner of {workspace_name} — Owlgarth Finances',
            template_name='email/workspace_ownership_new_owner',
            context={
                'user_name': user_name,
                'workspace_name': workspace_name,
                'former_owner_name': former_owner_name,
            },
        )

    @staticmethod
    def _send_ownership_former_owner_email(email, user_name, workspace_name, new_owner_name):
        EmailService.send_email(
            to=email,
            subject=f'{new_owner_name} is now the owner of {workspace_name} — Owlgarth Finances',
            template_name='email/workspace_ownership_former_owner',
            context={
                'user_name': user_name,
                'workspace_name': workspace_name,
                'new_owner_name': new_owner_name,
            },
        )


class WorkspaceInvitationService:
    """Email invitation lifecycle: create, list pending, resend, revoke, accept.

    Only the token hash is stored (WorkspaceInvitation.hash_token); the raw
    token exists solely inside the emailed accept link. Links die on
    expires_at (INVITATION_EXPIRY_DAYS from creation, restarted on resend)
    or on the accepted_at/revoked_at state stamps. Deleting the workspace
    deletes its invitations (FK CASCADE).
    """

    @staticmethod
    def _send_invitation_email(invitation, workspace, raw_token, admin_name):
        """Render the invitation email carrying the raw accept link."""
        accept_url = f'{settings.FRONTEND_URL}/invite?token={raw_token}'
        EmailService.send_email(
            to=invitation.email,
            subject=f'You were invited to {workspace.name} - Owlgarth Finances',
            template_name='email/workspace_invitation',
            context={
                'workspace_name': workspace.name,
                'admin_name': admin_name,
                'role': invitation.role,
                'accept_url': accept_url,
            },
        )

    @staticmethod
    def _get_scoped_invitation(workspace_id: int, invitation_id: int) -> WorkspaceInvitation:
        """Invitation row scoped to the workspace; a foreign or unknown id is 404."""
        invitation = WorkspaceInvitation.objects.for_workspace(workspace_id).filter(id=invitation_id).first()
        if not invitation:
            raise WorkspaceInvitationNotFoundError()
        return invitation

    @staticmethod
    @db_transaction.atomic
    def create(admin_user, workspace, email: str, role: str) -> tuple[WorkspaceInvitation, str]:
        """Create a pending invitation for an address that has no account.

        Any still-active earlier invitation for the same (workspace, email)
        is marked revoked first (superseded), so the newest link is the only
        consumable one. Returns ``(invitation, raw_token)`` - the CALLER
        emails the raw token after commit; it is not recoverable from the
        stored hash.
        """
        if role not in WorkspaceMemberService.ASSIGNABLE_ROLES:
            raise ValidationError(
                _('Cannot assign role: %(role)s. Allowed: %(allowed)s')
                % {'role': role, 'allowed': ', '.join(WorkspaceMemberService.ASSIGNABLE_ROLES)}
            )

        email = email.lower()
        WorkspaceInvitation.objects.filter(
            workspace=workspace,
            email=email,
            accepted_at__isnull=True,
            revoked_at__isnull=True,
        ).update(revoked_at=timezone.now())  # supersede prior actives

        raw_token = WorkspaceInvitation.generate_token()
        invitation = WorkspaceInvitation.objects.create(
            workspace=workspace,
            email=email,
            role=role,
            token_hash=WorkspaceInvitation.hash_token(raw_token),
            invited_by=admin_user,
            expires_at=timezone.now() + timedelta(days=INVITATION_EXPIRY_DAYS),
        )
        return invitation, raw_token

    @staticmethod
    def list_pending(workspace_id: int) -> list[WorkspaceInvitationOut]:
        """Pending (unaccepted, unrevoked, unexpired) invitations, newest first."""
        rows = WorkspaceInvitation.objects.for_workspace(workspace_id).filter(
            accepted_at__isnull=True, revoked_at__isnull=True, expires_at__gt=timezone.now()
        )
        return [WorkspaceInvitationOut.model_validate(row) for row in rows]

    @staticmethod
    @db_transaction.atomic
    def resend(admin_user, workspace_id: int, invitation_id: int) -> None:
        """Re-send a pending invitation: rotate the token, restart the expiry.

        An expired (but unaccepted, unrevoked) invitation can be re-sent;
        accepted or revoked ones raise WorkspaceInvitationNotPendingError.
        The email goes out after commit (Pattern A - on_commit inside the
        atomic method).
        """
        invitation = WorkspaceInvitationService._get_scoped_invitation(workspace_id, invitation_id)
        if invitation.accepted_at is not None or invitation.revoked_at is not None:
            raise WorkspaceInvitationNotPendingError()

        raw_token = WorkspaceInvitation.generate_token()
        invitation.token_hash = WorkspaceInvitation.hash_token(raw_token)
        invitation.expires_at = timezone.now() + timedelta(days=INVITATION_EXPIRY_DAYS)
        invitation.save(update_fields=['token_hash', 'expires_at'])

        admin_name = admin_user.full_name or admin_user.email
        db_transaction.on_commit(
            lambda: WorkspaceInvitationService._send_invitation_email(
                invitation, invitation.workspace, raw_token, admin_name
            )
        )

    @staticmethod
    @db_transaction.atomic
    def revoke(workspace_id: int, invitation_id: int) -> None:
        """Revoke a pending invitation; the emailed link stops working at once.

        Accepted or already-revoked invitations raise
        WorkspaceInvitationNotPendingError. An expired invitation can still
        be revoked (the stamp records the admin action on the row).
        """
        invitation = WorkspaceInvitationService._get_scoped_invitation(workspace_id, invitation_id)
        if invitation.accepted_at is not None or invitation.revoked_at is not None:
            raise WorkspaceInvitationNotPendingError()

        invitation.revoked_at = timezone.now()
        invitation.save(update_fields=['revoked_at'])

    @staticmethod
    def _validate_new_account_consent(accepted_terms_version: str | None, accepted_privacy_version: str | None) -> None:
        """Require register-parity consent versions on the new-account accept path.

        Only an unknown address creates an account, so only that path needs
        the TOS/privacy acceptance AuthService.register records. Runs BEFORE
        the account create: a missing or stale version raises with nothing
        written. The comparison and wording mirror the register schema's
        field_validators (core/schemas/auth.py) against the ACTIVE legal
        documents; validation lives here rather than on the schema because
        requiredness is path-dependent and both failures must answer the
        domain 400, not a Pydantic 422.
        """
        if not accepted_terms_version or not accepted_privacy_version:
            raise WorkspaceInvitationConsentRequiredError()

        required_terms = get_terms()['version']
        if accepted_terms_version != required_terms:
            raise WorkspaceInvitationTermsVersionInvalidError(required_terms)

        required_privacy = get_privacy()['version']
        if accepted_privacy_version != required_privacy:
            raise WorkspaceInvitationPrivacyVersionInvalidError(required_privacy)

    @staticmethod
    @db_transaction.atomic
    def accept(
        raw_token: str,
        password: str | None,
        full_name: str | None,
        accepted_terms_version: str | None = None,
        accepted_privacy_version: str | None = None,
        ip_address: str | None = None,
        acting_user=None,
    ) -> dict:
        """Consume an invitation link (public flow - the token is the credential).

        - Unknown address: create the account with the invitee's OWN
          password (the only path that sets an initial password from the
          request), record the TOS/privacy consent rows that
          AuthService.register records, add the member row, stamp
          accepted_at. Both consent versions are REQUIRED here and
          validated against the active legal documents (register parity);
          a missing or stale version answers 400 with nothing written.
        - Signed-in user whose email matches the invitation: attach them
          to the workspace (no password, no consent fields involved).
        - Signed-in user with a different email, or an anonymous request
          for an address that registered in the meantime: clear domain
          errors (400) that leave the invitation pending.

        Unknown, expired, revoked, and already-accepted tokens all raise
        WorkspaceInvitationInvalidError (one generic reply). The token
        resolves through an unlocked lookup first (an unknown token
        fails while holding no lock), then the WORKSPACE row is locked
        and the invitation row re-locked and re-checked under it - the
        same workspace-first order add_member and delete_workspace take,
        so every transaction touching these rows acquires its locks in
        one order and none can cycle.
        """
        token_hash = WorkspaceInvitation.hash_token(raw_token)

        # Phase 1 - unlocked resolution: a bogus token fails without any lock.
        invitation = WorkspaceInvitation.objects.filter(token_hash=token_hash).first()
        if invitation is None:
            raise WorkspaceInvitationInvalidError()

        # Phase 2 - lock the workspace first: the same lock add_member holds
        # across its supersede update and member-limit check, and the lock
        # delete_workspace holds across the whole records sweep. Workspace
        # before invitation everywhere - no two transactions can take these
        # two locks in opposite orders and deadlock.
        try:
            workspace = Workspace.objects.select_for_update().get(id=invitation.workspace_id)
        except Workspace.DoesNotExist:  # pragma: no cover - concurrent delete between the two reads
            raise WorkspaceInvitationInvalidError()

        # Phase 3 - re-read by token hash under the lock: the row may have
        # been accepted, revoked, or expired while we waited, and a
        # concurrent resend rotates the hash so the old link stops working.
        invitation = WorkspaceInvitation.objects.select_for_update().filter(token_hash=token_hash).first()
        if invitation is None:  # pragma: no cover - rotated/cascaded away while waiting on the workspace lock
            raise WorkspaceInvitationInvalidError()
        if (
            invitation.accepted_at is not None
            or invitation.revoked_at is not None
            or invitation.expires_at <= timezone.now()
        ):
            raise WorkspaceInvitationInvalidError()

        email = invitation.email
        if acting_user is not None and acting_user.email != email:
            raise WorkspaceInvitationEmailMismatchError(email=email)

        existing_user = User.objects.filter(email=email).first()
        if existing_user and acting_user is None:
            raise WorkspaceInvitationAccountExistsError()

        member_count = WorkspaceMember.objects.filter(workspace=workspace).count()
        if member_count >= settings.WORKSPACE_MAX_MEMBERS:
            raise WorkspaceMemberLimitReachedError()

        if existing_user:
            user = existing_user
            new_member = WorkspaceMember.objects.create(workspace=workspace, user=user, role=invitation.role)
            if user.current_workspace_id is None:
                user.current_workspace = workspace
                user.save(update_fields=['current_workspace'])
        else:
            if not password:
                raise WorkspaceInvitationPasswordRequiredError()
            WorkspaceInvitationService._validate_new_account_consent(accepted_terms_version, accepted_privacy_version)
            user = User.objects.create_user(
                email=email,
                password=password,
                full_name=full_name,
                current_workspace_id=workspace.id,
                is_active=True,
            )
            new_member = WorkspaceMember.objects.create(workspace=workspace, user=user, role=invitation.role)
            # Same transaction as the account create (register parity) - a
            # failure above already aborted before any write; these rows only
            # exist once the whole accept commits. Deferred import: users.services
            # imports workspaces services, so a module-level import would cycle.
            from users.services import UserService

            UserService.record_consent(user, ConsentType.TERMS_OF_SERVICE, accepted_terms_version, ip_address)
            UserService.record_consent(user, ConsentType.PRIVACY_POLICY, accepted_privacy_version, ip_address)

        invitation.accepted_at = timezone.now()
        invitation.save(update_fields=['accepted_at'])

        return {'workspace_id': workspace.id, 'user_id': user.id, 'member_id': new_member.id}


def _v1_to_v2(blob: dict) -> dict:
    """Upgrade a v1 member-settings blob to v2: add the home layout facet
    with no stored preference.

    Pure module-level function (the _UPGRADE_STEPS contract): no DB access,
    never mutates the input - returns a shallow copy with the facet added
    only when absent (a defensive setdefault: v1 blobs cannot carry it).
    A non-dict stored value passes through unchanged: the pipeline runs
    before the garbage-tolerant normalizer, which degrades it on read.
    """
    if not isinstance(blob, dict):
        return blob
    upgraded = dict(blob)
    upgraded.setdefault('home', {'sections': None})
    return upgraded


# Write-side currency-code shape (currencies.schemas.CurrencyCode's
# pattern); the read side degrades a malformed stored code to None instead
# of raising - compiled once, used by _chart_field_or_none.
_CURRENCY_CODE_RE = re.compile(r'^[A-Z]{3,8}$')


def _v2_to_v3(blob: dict) -> dict:
    """Upgrade a v2 member-settings blob to v3: add the chart settings and
    pinned categories to the home facet with no stored preference.

    Pure module-level function (the _UPGRADE_STEPS contract): no DB access,
    never mutates the input - returns a shallow copy with the facets added
    only when absent (a defensive setdefault: v2 blobs cannot carry them).
    A blob whose home facet is not a dict passes through unchanged: the
    pipeline runs before the garbage-tolerant normalizer, which degrades it
    on read (and _v1_to_v2 has already ensured a fresh-shaped home facet for
    any blob it upgrades, so only hand-crafted rows can lack one).
    """
    if not isinstance(blob, dict):
        return blob
    upgraded = dict(blob)
    home = upgraded.get('home')
    if not isinstance(home, dict):
        upgraded['home'] = {'sections': None, 'charts': None, 'pinned_category_ids': None}
        return upgraded
    home = dict(home)
    home.setdefault('charts', None)
    home.setdefault('pinned_category_ids', None)
    upgraded['home'] = home
    return upgraded


def _v3_to_v4(blob: dict) -> dict:
    """Upgrade a v3 member-settings blob to v4: add the calendar
    saved-view facet with no stored preference.

    Pure module-level function (the _UPGRADE_STEPS contract): no DB access,
    never mutates the input - returns a shallow copy with the facet added
    only when absent (a defensive setdefault: v3 blobs cannot carry it).
    A non-dict stored value passes through unchanged: the pipeline runs
    before the garbage-tolerant normalizer, which degrades it on read.
    """
    if not isinstance(blob, dict):
        return blob
    upgraded = dict(blob)
    upgraded.setdefault('calendar', {'view': None, 'layers': None})
    return upgraded


class UserWorkspaceSettingsService:
    """Personal per-(user, workspace) page-defaults blob; no role gate.

    The user+workspace filter IS the isolation (personal-resource pattern,
    BookmarkService exemplar): every query goes through
    for_workspace(workspace_id) with a user filter, so another member's row
    is invisible - never 403. Reads are garbage-tolerant and never write
    back: the stored blob is re-normalized on every read, and repairs or
    upgrades persist only through update().
    """

    CURRENT_VERSION = 4

    # Upgrade pipeline: _UPGRADE_STEPS[source - 1] upgrades a blob from
    # `source` to `source + 1` (pure functions, no DB access). v1 is the
    # greenfield schema; _v1_to_v2 adds the home layout facet, so an
    # older blob reads as the default layout; _v2_to_v3 adds the chart
    # settings and pinned categories to that facet; _v3_to_v4 adds the
    # calendar saved-view facet. A future v5 appends its step to the end
    # of this tuple.
    _UPGRADE_STEPS: tuple[Callable[[dict], dict], ...] = (_v1_to_v2, _v2_to_v3, _v3_to_v4)

    # Read-side allowlists derived from the schema Literals (get_args) so
    # the garbage filter and the PATCH 422 gates cannot drift apart.
    _TYPE_VALUES = frozenset(get_args(TransactionsTypeValue))
    _CALENDAR_LAYER_VALUES = frozenset(get_args(CalendarLayerValue))

    # Home layout allowlist AND default order, from the schema Literal's
    # declaration order (get_args preserves it): the garbage filter, the
    # PATCH 422 gate, the missing-section merge and the charts map's
    # widget-key filter all read this one tuple.
    _HOME_SECTION_ORDER: tuple[str, ...] = get_args(HomeSectionKey)

    # Visibility a section key reads when _sections_or_none merges it
    # into a stored layout that predates it, keyed like
    # _HOME_SECTION_ORDER (every key listed: a key missing here would
    # silently merge visible). The original Dashboard sections shipped
    # visible; catalog widgets added later are off by default, so a saved
    # layout stays exactly as the user left it until they switch the new
    # widget on. The frontend's normalizeHomeLayout mirrors this map -
    # change both sides together (a one-sided change corrupts the stored
    # blob on the next save round-trip).
    _HOME_SECTION_DEFAULT_VISIBLE: dict[str, bool] = {
        'accounts': True,
        'budget': True,
        'upcoming': True,
        'recent': True,
        'cashflow': True,
        'balance-trend': False,
        'category': False,
        'pinned': False,
    }

    # Chart-settings entry fields per widget key: frozenset = allowed
    # scalar literals (derived from the schema Literals via get_args so
    # the garbage filter and the PATCH 422 gates cannot drift apart),
    # None = the two non-scalar fields handled by name in
    # _chart_field_or_none (the CurrencyCode-pattern currency, and the
    # string-list hidden_series). Declaration order matches the schema.
    _CHART_FIELDS: dict[str, frozenset | None] = {
        'range': frozenset(get_args(ChartRangeValue)),
        'currency': None,
        'view': frozenset(get_args(ChartViewValue)),
        'sort': frozenset(get_args(ChartSortValue)),
        'metric': frozenset(get_args(ChartMetricValue)),
        'top_n': frozenset(get_args(ChartTopNValue)),
        'compare': frozenset(get_args(ChartCompareValue)),
        'scope': frozenset(get_args(ChartScopeValue)),
        'hidden_series': None,
        'width': frozenset(get_args(ChartWidthValue)),
    }

    # Facet table per page: frozenset = allowed scalar literals,
    # None = the list-typed facet (transactions.type filters
    # TransactionsTypeValue, calendar.layers filters CalendarLayerValue;
    # _normalize_settings resolves the per-facet list handler by name).
    _PAGE_FACETS: dict[str, dict[str, frozenset[str] | None]] = {
        'planned': {
            'status': frozenset(get_args(PlannedStatus)),
            'range': frozenset(get_args(RangePreset)),
            'view': frozenset(get_args(PlannedView)),
            'ordering': frozenset(get_args(PlannedOrdering)),
        },
        'transactions': {
            'range': frozenset(get_args(RangePreset)),
            'type': None,
            'ordering': frozenset(get_args(TransactionsOrdering)),
        },
        'transfers': {'range': frozenset(get_args(RangePreset))},
        'calendar': {
            'view': frozenset(get_args(CalendarViewValue)),
            'layers': None,
        },
    }

    @staticmethod
    def _fresh_settings() -> dict:
        """Fresh-row blob: every facet null = no preference (the page
        falls back to its built-in client-side; a future built-in change
        is followed by no-preference users). Fresh nested dicts every
        call."""
        return {
            'planned': {'status': None, 'range': None, 'view': None, 'ordering': None},
            'transactions': {'range': None, 'type': None, 'ordering': None},
            'transfers': {'range': None},
            'calendar': {'view': None, 'layers': None},
            'home': {'sections': None, 'charts': None, 'pinned_category_ids': None},
        }

    @staticmethod
    def _value_or_none(value: object, allowed: frozenset[str]) -> str | None:
        """Known literal passes through; anything else (unknown string,
        wrong type, absent) degrades to None - the page falls back to its
        built-in."""
        return value if isinstance(value, str) and value in allowed else None

    @staticmethod
    def _types_or_none(value: object) -> list[str] | None:
        """transactions.type from a stored blob: keep known literals,
        deduped preserving first occurrence (the update schema's
        validator idiom); a non-list, or nothing known, degrades to None.

        The comprehension filters to strings BEFORE dict.fromkeys so an
        unhashable member (hand-edited blob containing objects/arrays)
        cannot raise TypeError on the read path.
        """
        if not isinstance(value, list):
            return None
        known = list(
            dict.fromkeys(
                item for item in value if isinstance(item, str) and item in UserWorkspaceSettingsService._TYPE_VALUES
            )
        )
        return known or None

    @staticmethod
    def _layers_or_none(value: object) -> list[str] | None:
        """calendar.layers from a stored blob: keep known literals,
        deduped preserving first occurrence (the update schema's
        validator idiom, mirroring _types_or_none against the
        CalendarLayerValue allowlist); a non-list, or nothing known,
        degrades to None - the page opens with the endpoint's default
        layers. The string pre-filter keeps unhashable members from
        raising TypeError on the read path.
        """
        if not isinstance(value, list):
            return None
        known = list(
            dict.fromkeys(
                item
                for item in value
                if isinstance(item, str) and item in UserWorkspaceSettingsService._CALENDAR_LAYER_VALUES
            )
        )
        return known or None

    @staticmethod
    def _hidden_series_or_none(value: object) -> list[str] | None:
        """hidden_series from a stored blob: strings only (series keys are
        widget-specific, so there is no server-side vocabulary to filter
        against), deduped preserving first occurrence, capped at the
        schema bound; a non-list or nothing valid degrades to None (every
        series shown - the widget falls back to its built-in).
        """
        if not isinstance(value, list):
            return None
        known = list(dict.fromkeys(item for item in value if isinstance(item, str)))
        return known[:CHART_HIDDEN_SERIES_MAX] or None

    @staticmethod
    def _chart_field_or_none(field: str, value: object) -> object:
        """One chart-settings field from a stored blob: a known literal (or
        a well-formed value for the non-scalar fields) passes through;
        anything else - unknown value, wrong type, absent - degrades to
        None and the widget falls back to its built-in default (invalid
        values fall back to defaults).
        """
        service = UserWorkspaceSettingsService
        allowed = service._CHART_FIELDS[field]
        if allowed is not None:
            # bool is an int subclass: exclude it so a hand-edited true
            # can never pass an int literal set.
            return value if not isinstance(value, bool) and value in allowed else None
        if field == 'currency':
            # Write side: the CurrencyCode pattern. Read side degrades a
            # malformed code to None (the widget's default currency).
            return value if isinstance(value, str) and _CURRENCY_CODE_RE.fullmatch(value) else None
        return service._hidden_series_or_none(value)

    @staticmethod
    def _charts_or_none(value: object) -> dict[str, dict] | None:
        """charts map from a stored blob: known widget keys only (the same
        tuple as the section layout - the charts map's allowlist and the
        PATCH 422 gate read one Literal), each surviving entry normalized
        field-by-field into the full 10-field shape (unknown fields
        dropped, invalid values -> None); an entry that is not a dict or
        carries no known field is dropped.

        Worked examples (widget keys today: accounts, budget, upcoming,
        recent):
          _charts_or_none({'budget': {'range': 6, 'bogus': 'x', 'view': 'desk'},
                           'gauge': {'range': 12},
                           'recent': 'garbage'})
            -> {'budget': {'range': 6, 'currency': None, 'view': None,
                           'sort': None, 'metric': None, 'top_n': None,
                           'compare': None, 'scope': None,
                           'hidden_series': None, 'width': None}}
          ('bogus' dropped as an unknown field, 'desk' degraded as an
          unknown literal, 'gauge' dropped as an unknown widget key,
          'recent' dropped as a non-dict entry - the remaining known
          fields still produce the full entry shape).
          _charts_or_none({'budget': {'frobnicate': 1}}) -> None
          (the only entry carried no known field).
        A non-dict map, or one with no surviving entry, degrades to None
        (every widget keeps its built-in chart defaults - any degraded
        facet behaves exactly like a fresh no-preference row).
        """
        service = UserWorkspaceSettingsService
        if not isinstance(value, dict):
            return None
        charts: dict[str, dict] = {}
        for widget_key, raw_entry in value.items():
            if widget_key not in service._HOME_SECTION_ORDER or not isinstance(raw_entry, dict):
                continue
            if not any(field in raw_entry for field in service._CHART_FIELDS):
                continue  # no known field: nothing to normalize, drop the entry
            entry = {
                field: service._chart_field_or_none(field, raw_entry.get(field)) for field in service._CHART_FIELDS
            }
            charts[widget_key] = entry
        return charts or None

    @staticmethod
    def _pinned_ids_or_none(value: object) -> list[int] | None:
        """pinned_category_ids from a stored blob: positive integer ids
        only (bool excluded - an int subclass that would smuggle true in
        as 1), deduped preserving first occurrence, capped at the schema
        bound (a hand-edited blob keeps its first pins). A non-list or
        nothing valid degrades to None (no pins - the widget renders its
        empty state).

        Worked examples:
          _pinned_ids_or_none([7, 'x', 7, 0, -2, True, 3, 11, 5, 9])
            -> [7, 3, 11, 5]  ('x' wrong type, 7 duplicate, 0/-2 not
            positive, True a bool, the rest capped at four)
          _pinned_ids_or_none('garbage') -> None
        """
        if not isinstance(value, list):
            return None
        known = list(
            dict.fromkeys(item for item in value if isinstance(item, int) and not isinstance(item, bool) and item > 0)
        )
        return known[:PINNED_CATEGORY_MAX] or None

    @staticmethod
    def _sections_or_none(value: object) -> list[dict] | None:
        """sections list from a stored blob: the user's known sections in
        stored order, then every default section MISSING from the list
        merged in at its default place - each after its nearest
        default-order predecessor already present in the list, or at the
        front when none of its default predecessors is, so a section
        added later appears where the default puts it. Merged-in sections
        read their per-key default visibility
        (_HOME_SECTION_DEFAULT_VISIBLE): the original sections merge
        visible, catalog widgets added after the layout was saved merge
        hidden. Unknown keys and wrong shapes drop, the first occurrence
        of a key wins, a missing ``visible`` on a stored entry reads
        True.

        Absent/null/not-a-list/no-known-entry degrades to None (no
        preference - the Dashboard falls back to its built-in order
        client-side, so any degraded facet behaves exactly like a fresh
        no-preference row).
        """
        service = UserWorkspaceSettingsService
        if not isinstance(value, list):
            return None
        order = service._HOME_SECTION_ORDER
        seen: dict[str, dict] = {}
        for entry in value:
            if not isinstance(entry, dict):
                continue
            key = entry.get('key')
            if key not in order or key in seen:
                continue
            seen[key] = {'key': key, 'visible': bool(entry.get('visible', True))}
        if not seen:
            return None
        sections = list(seen.values())
        for default_key in order:
            if default_key in seen:
                continue
            positions = {section['key']: idx for idx, section in enumerate(sections)}
            insert_at = 0
            for predecessor in reversed(order[: order.index(default_key)]):
                if predecessor in positions:
                    insert_at = positions[predecessor] + 1
                    break
            sections.insert(
                insert_at,
                {'key': default_key, 'visible': service._HOME_SECTION_DEFAULT_VISIBLE.get(default_key, True)},
            )
        return sections

    @staticmethod
    def _home_or_none(value: object) -> dict:
        """home facet from a stored blob: the three sub-facets (the
        section layout, the per-widget chart settings map, the pinned
        category ids) normalize independently via _sections_or_none,
        _charts_or_none and _pinned_ids_or_none - a degraded sub-facet
        behaves exactly like a fresh no-preference row. The chart
        normalizers' docblocks carry the worked examples the frontend
        mirrors client-side.
        """
        service = UserWorkspaceSettingsService
        raw = value if isinstance(value, dict) else {}
        return {
            'sections': service._sections_or_none(raw.get('sections')),
            'charts': service._charts_or_none(raw.get('charts')),
            'pinned_category_ids': service._pinned_ids_or_none(raw.get('pinned_category_ids')),
        }

    @staticmethod
    def _normalize_settings(blob: object) -> dict:
        """Garbage-tolerant view of a stored blob: unknown top-level and
        page keys dropped, unknown or wrong-typed facet values -> None,
        list-typed facets filtered + deduped, the home layout normalized
        via _home_or_none. Returns the full shape (four pages plus the
        home layout) even for a wholly absent or non-dict blob (all
        facets None - null resolves to the page built-in client-side, so
        any degraded facet behaves exactly like a fresh no-preference
        row).
        """
        blob = blob if isinstance(blob, dict) else {}
        service = UserWorkspaceSettingsService
        normalized = {}
        for page, facets in service._PAGE_FACETS.items():
            raw_page = blob.get(page)
            raw_page = raw_page if isinstance(raw_page, dict) else {}
            normalized_page = {}
            for facet, allowed in facets.items():
                value = raw_page.get(facet)
                if allowed is None:
                    # List-typed facet: each carries its own vocabulary
                    # and handler (transactions.type filters
                    # TransactionsTypeValue, calendar.layers filters
                    # CalendarLayerValue).
                    if facet == 'layers':
                        normalized_page[facet] = service._layers_or_none(value)
                    else:
                        normalized_page[facet] = service._types_or_none(value)
                else:
                    normalized_page[facet] = service._value_or_none(value, allowed)
            normalized[page] = normalized_page
        normalized['home'] = service._home_or_none(blob.get('home'))
        return normalized

    @staticmethod
    def _upgrade(blob: dict, version: int) -> tuple[dict, int]:
        """Pure upgrade pipeline to CURRENT_VERSION (no DB access).

        A version below 1 (fabricated row - the version >= 1 check
        constraint normally forbids it) floors to the oldest known version
        and walks the whole chain; a version above
        CURRENT_VERSION (blob written by a newer server before a
        rollback - legal per the constraint) reads what it can, since the
        facet normalizer is version-blind, and is REPORTED as
        CURRENT_VERSION. Upgraded blobs persist only via the next update,
        never on read.
        """
        version = max(version, 1)
        steps = UserWorkspaceSettingsService._UPGRADE_STEPS[version - 1 :]
        for step in steps:
            blob = step(blob)
        return blob, min(version + len(steps), UserWorkspaceSettingsService.CURRENT_VERSION)

    @staticmethod
    def _get_or_create(user, workspace_id: int) -> UserWorkspaceSettings:
        """Row for (user, workspace), created with the fresh default blob.

        workspace_id is repeated as an explicit lookup kwarg because
        QuerySet.get_or_create does NOT propagate the queryset's
        for_workspace() filter into the create params - without it the
        create path would build a row with no workspace and die in
        WorkspaceScopedModel.save(). get_or_create handles the
        concurrent-create race internally (nested atomic + re-get on
        IntegrityError), matching the UserService.get_or_create_preferences
        precedent.
        """
        row, _created = UserWorkspaceSettings.objects.for_workspace(workspace_id).get_or_create(
            user=user,
            workspace_id=workspace_id,
            defaults={
                'settings': UserWorkspaceSettingsService._fresh_settings(),
                'version': UserWorkspaceSettingsService.CURRENT_VERSION,
                'created_by': user,
                'updated_by': user,
            },
        )
        return row

    @staticmethod
    def get(user, workspace_id: int) -> dict:
        """Response-ready settings dict for (user, workspace).

        get_or_create: a user who never touched defaults still gets the
        full fresh shape. Reads NEVER write back - a stored blob that
        needed upgrading or garbage-filtering is repaired in memory only;
        the normalized form lands on the next update().
        """
        row = UserWorkspaceSettingsService._get_or_create(user, workspace_id)
        blob, version = UserWorkspaceSettingsService._upgrade(row.settings, row.version)
        return {'version': version, **UserWorkspaceSettingsService._normalize_settings(blob)}

    @staticmethod
    @db_transaction.atomic
    def update(user, workspace_id: int, data: UserWorkspaceSettingsUpdate) -> dict:
        """Page-level-replace PATCH; returns the full GET shape.

        Only page keys present in the payload are touched (model_fields_set
        on the top model); each present page REPLACES its whole sub-object.
        CRITICAL: each page is dumped WITHOUT exclude_unset - a top-level
        model_dump(exclude_unset=True) CASCADES into nested models in
        Pydantic v2 and would drop omitted facets from the page dict
        entirely, breaking the replace-with-null contract and the response
        model. The full page dump carries explicit None for every omitted
        facet. The stored blob is re-normalized before the patch applies
        (writes never trust the stored blob), and the save writes
        version=CURRENT_VERSION - the upgrade write-back path.
        """
        row = UserWorkspaceSettingsService._get_or_create(user, workspace_id)
        blob, _version = UserWorkspaceSettingsService._upgrade(row.settings, row.version)
        blob = UserWorkspaceSettingsService._normalize_settings(blob)

        for page in data.model_fields_set:
            page_data = getattr(data, page)
            if page_data is not None:
                blob[page] = page_data.model_dump()

        row.settings = blob
        row.version = UserWorkspaceSettingsService.CURRENT_VERSION
        row.updated_by = user
        row.save()
        return {'version': row.version, **blob}
