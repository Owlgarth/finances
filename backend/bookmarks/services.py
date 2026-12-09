"""Business logic for the bookmarks app (personal quick-access links)."""

from django.db import transaction as db_transaction
from django.db.models import Max, Q
from django.utils import timezone
from django.utils.translation import gettext as _

from accounts.models import Account
from bookmarks.exceptions import (
    BookmarkAccountNotFoundError,
    BookmarkAccountTargetRequiredError,
    BookmarkBudgetNotFoundError,
    BookmarkBudgetTargetRequiredError,
    BookmarkCurrencyNotEnabledError,
    BookmarkDuplicateNameError,
    BookmarkFilterTargetNotAllowedError,
    BookmarkInvalidTargetError,
    BookmarkNotFoundError,
    BookmarkOrderMismatchError,
)
from bookmarks.models import BOOKMARK_PARAM_KINDS, Bookmark, BookmarkKind
from bookmarks.schemas import BookmarkCreate, BookmarkUpdate, BookmarkVisibility
from budgeting.models import Budget
from common.exceptions import ValidationError
from currencies.services import CurrencyCatalogService


class BookmarkService:
    @staticmethod
    def _next_position(user, workspace_id: int) -> int:
        """Position for a new bookmark: append at the end of the user's own list (0 first)."""
        current_max = Bookmark.objects.filter(user=user, workspace_id=workspace_id).aggregate(Max('position'))[
            'position__max'
        ]
        return 0 if current_max is None else current_max + 1

    @staticmethod
    def _check_ci_duplicate(user, workspace_id: int, name: str, exclude_id: int | None = None) -> None:
        queryset = Bookmark.objects.filter(user=user, workspace_id=workspace_id, name__iexact=name)
        if exclude_id is not None:
            queryset = queryset.exclude(id=exclude_id)
        if queryset.exists():
            raise BookmarkDuplicateNameError()

    @staticmethod
    def _validate_target(workspace_id: int, data: BookmarkCreate) -> 'tuple[Budget | None, Account | None]':
        """Validate kind/field coherence; resolve the target FK.

        Budget bookmarks: the budget must belong to the workspace and the
        currency must be enabled in the workspace. The currency is
        deliberately NOT checked against the budget's own currency set: the
        design contract keeps the check loose so a stale bookmark degrades
        gracefully on the page instead of being rejected at save time.
        Account bookmarks: the account must belong to the workspace;
        archived accounts stay bookmarkable (mirroring inactive budgets).
        List bookmarks (transactions/planned/transfers) carry params only.
        Returns the resolved (Budget, Account) - None where the kind has
        none.

        Runs before the name-duplicate check: a target error is the more
        specific mistake (resolution order is a UX contract).
        """
        if data.kind == BookmarkKind.BUDGET:
            if data.budget_id is None or data.currency_code is None:
                raise BookmarkBudgetTargetRequiredError()
            if data.params:
                raise BookmarkInvalidTargetError(_('Budget bookmarks cannot carry filter params'))
            budget = Budget.objects.for_workspace(workspace_id).filter(id=data.budget_id).first()
            if not budget:
                raise BookmarkBudgetNotFoundError()
            enabled_codes = {currency.code for currency in CurrencyCatalogService.list_enabled(workspace_id)}
            if data.currency_code not in enabled_codes:
                raise BookmarkCurrencyNotEnabledError()
            return budget, None

        if data.kind == BookmarkKind.ACCOUNT:
            if data.account_id is None:
                raise BookmarkAccountTargetRequiredError()
            if data.params:
                raise BookmarkInvalidTargetError(_('Account bookmarks cannot carry filter params'))
            if data.budget_id is not None or data.currency_code is not None:
                # Only budget bookmarks reference a budget or currency - the
                # create validation, not the DB constraint (an unguarded row
                # would 500 on bookmark_filter_kind_targetless).
                raise BookmarkFilterTargetNotAllowedError()
            account = Account.objects.for_workspace(workspace_id).filter(id=data.account_id).first()
            if not account:
                raise BookmarkAccountNotFoundError()
            return None, account

        if data.budget_id is not None or data.currency_code is not None or data.account_id is not None:
            raise BookmarkFilterTargetNotAllowedError()
        return None, None

    @staticmethod
    def _validate_update_target(workspace_id: int, bookmark: Bookmark, data: BookmarkUpdate) -> None:
        """Apply the create validations to an update's editable target (D75).

        The stored kind and target entity stay fixed; only the facets the
        kind actually carries are writable. A budget bookmark must keep a
        currency (BookmarkBudgetTargetRequiredError) and must not carry
        params; an account bookmark has no editable target at all; a list
        bookmark must not carry a currency (the create rule - only budget
        bookmarks reference a currency). The create rule that the currency
        must be enabled in the workspace applies only when the update
        CHANGES currency_code: a rename that keeps the stored currency
        still succeeds after that currency was disabled (a stale bookmark
        degrades gracefully on the page - the _validate_target design
        contract), while moving the bookmark to another currency requires
        that currency to be enabled (the create check, same error).
        """
        if bookmark.kind == BookmarkKind.BUDGET:
            if data.currency_code is None:
                raise BookmarkBudgetTargetRequiredError()
            if data.params:
                raise BookmarkInvalidTargetError(_('Budget bookmarks cannot carry filter params'))
            if data.currency_code != bookmark.currency_code:
                enabled_codes = {currency.code for currency in CurrencyCatalogService.list_enabled(workspace_id)}
                if data.currency_code not in enabled_codes:
                    raise BookmarkCurrencyNotEnabledError()
            return

        if bookmark.kind == BookmarkKind.ACCOUNT and data.params:
            # Kind-specific mistake before the generic currency rule.
            raise BookmarkInvalidTargetError(_('Account bookmarks cannot carry filter params'))
        if data.currency_code is not None:
            raise BookmarkFilterTargetNotAllowedError()

    @staticmethod
    def get(user, workspace_id: int, bookmark_id: int) -> Bookmark:
        """Get one of the user's own bookmarks in the workspace (404 otherwise)."""
        bookmark = (
            Bookmark.objects.for_workspace(workspace_id)
            .select_related('budget')
            .filter(user=user, id=bookmark_id)
            .first()
        )
        if not bookmark:
            raise BookmarkNotFoundError()
        return bookmark

    @staticmethod
    def list(user, workspace_id: int) -> 'list[Bookmark]':
        # NOTE: the annotation is quoted - `list` is shadowed by the staticmethod
        # above inside this class body (categories/services.py precedent).
        """List the user's own bookmarks (archived included), in (position, id) order."""
        return list(
            Bookmark.objects.for_workspace(workspace_id)
            .filter(user=user)
            .select_related('budget')
            .order_by('position', 'id')
        )

    @staticmethod
    @db_transaction.atomic
    def create(user, workspace_id: int, data: BookmarkCreate) -> Bookmark:
        """Create a bookmark (target validated per kind, CI-unique name, next position).

        Target-kind bookmarks (budget, account) always store params == {} -
        the service-layer half of the coherence contract (the DB constraints
        cover only kind/target-FK/currency; JSONField equality against {} is
        not cleanly expressible there, per the model docstring).
        """
        budget, account = BookmarkService._validate_target(workspace_id, data)
        BookmarkService._check_ci_duplicate(user, workspace_id, data.name)

        return Bookmark.objects.create(
            workspace_id=workspace_id,
            user=user,
            kind=data.kind,
            name=data.name,
            icon=data.icon,
            color=data.color,
            position=BookmarkService._next_position(user, workspace_id),
            budget=budget,
            account=account,
            currency_code=data.currency_code,
            params=data.params if budget is None and account is None else {},
            created_by=user,
            updated_by=user,
        )

    @staticmethod
    @db_transaction.atomic
    def update(user, workspace_id: int, bookmark_id: int, data: BookmarkUpdate) -> Bookmark:
        """Full-replace the editable fields: name/icon/color plus the kind's
        editable target facet (D75).

        icon/color are direct assignments, so an omitted key stores the
        schema default (None) - it CLEARS the field; that is the documented
        full-replace behavior, pinned by test. The target is editable within
        the kind: params for list bookmarks (omitted key stores {} - a plain
        page link), currency_code for budget bookmarks (omitted key fails
        the create validation - a budget bookmark always carries a
        currency; moving it to another currency requires that currency to
        be enabled - the create check - while keeping the stored currency
        is exempt, so a rename survives a later disable). Kind and the
        budget or account stay fixed: the schema has no members for them,
        and recreating the bookmark is the documented way to change the
        kind or target entity.
        """
        bookmark = BookmarkService.get(user, workspace_id, bookmark_id)

        if data.name.lower() != bookmark.name.lower():
            BookmarkService._check_ci_duplicate(user, workspace_id, data.name, exclude_id=bookmark_id)

        BookmarkService._validate_update_target(workspace_id, bookmark, data)

        bookmark.name = data.name
        bookmark.icon = data.icon
        bookmark.color = data.color
        if bookmark.kind == BookmarkKind.BUDGET:
            bookmark.currency_code = data.currency_code
        elif bookmark.kind in BOOKMARK_PARAM_KINDS:
            bookmark.params = data.params
        bookmark.updated_by = user
        bookmark.save()
        return bookmark

    @staticmethod
    @db_transaction.atomic
    def set_visibility(user, workspace_id: int, bookmark_id: int, data: BookmarkVisibility) -> Bookmark:
        """Partial update of the pinned toggle (exclude_unset semantics).

        An omitted flag is left unchanged - sending False is a real write,
        not an omission. Pinned is the one visibility setting (D73): pinned
        rows render in the sidebar and More menu; unpinned rows stay on the
        manage page only.
        """
        bookmark = BookmarkService.get(user, workspace_id, bookmark_id)
        for field, value in data.model_dump(exclude_unset=True).items():
            setattr(bookmark, field, value)
        bookmark.updated_by = user
        bookmark.save()
        return bookmark

    @staticmethod
    @db_transaction.atomic
    def move(user, workspace_id: int, bookmark_id: int, direction: str) -> Bookmark:
        """Swap the bookmark with its adjacent neighbor in the (position, id) ordering.

        That ordering is the FULL own-bookmark list (archived rows included) -
        the same ordering list() returns - so archived rows keep their
        relative place while rows reorder around them. Moving past either end
        is a documented no-op returning the bookmark unchanged (the manage
        page disables the boundary chevron; the server degrades gracefully).

        Both rows are locked in ascending id order (categories merge
        precedent) so concurrent moves over the same pair can never deadlock,
        and the post-lock len() check surfaces a concurrent delete as a
        domain 404 instead of a 500.
        """
        if direction not in ('up', 'down'):
            raise ValidationError(_('direction must be one of: up, down'))

        bookmark = BookmarkService.get(user, workspace_id, bookmark_id)

        own = Bookmark.objects.for_workspace(workspace_id).filter(user=user)
        if direction == 'up':
            neighbor = (
                own.filter(Q(position__lt=bookmark.position) | Q(position=bookmark.position, id__lt=bookmark.id))
                .order_by('-position', '-id')
                .first()
            )
        else:
            neighbor = (
                own.filter(Q(position__gt=bookmark.position) | Q(position=bookmark.position, id__gt=bookmark.id))
                .order_by('position', 'id')
                .first()
            )
        if neighbor is None:
            return bookmark

        # Serialize concurrent moves touching either row: lock both in id
        # order and re-verify both still exist (a concurrent request may have
        # deleted the neighbor while this one waited). Must materialize via
        # list(): .count() compiles to an aggregate query, from which Django
        # silently strips FOR UPDATE (Postgres forbids it), acquiring no
        # locks at all.
        locked = list(Bookmark.objects.select_for_update().filter(id__in=[bookmark.id, neighbor.id]).order_by('id'))
        if len(locked) != 2:
            raise BookmarkNotFoundError()
        locked_by_id = {row.id: row for row in locked}
        current = locked_by_id[bookmark.id]
        current_neighbor = locked_by_id[neighbor.id]

        if current.position != current_neighbor.position:
            current.position, current_neighbor.position = current_neighbor.position, current.position
        else:
            # Equal positions (sparse collision, e.g. two rows sharing the
            # default 0): a plain swap would be a no-op. Re-normalize the
            # pair so the post-move first row keeps the shared position and
            # the other lands right after it.
            if direction == 'up':
                current_neighbor.position = current.position + 1
            else:
                current.position = current_neighbor.position + 1

        for row in (current, current_neighbor):
            row.updated_by = user
            row.save(update_fields=['position', 'updated_by', 'updated_at'])
        return current

    @staticmethod
    @db_transaction.atomic
    def set_order(user, workspace_id: int, ids: 'list[int]') -> 'list[Bookmark]':
        """Rewrite the user's bookmark order from an explicit id list.

        The payload must be exactly the user's own bookmark set in the
        workspace: same members, no duplicates, any order (the currencies
        set_enabled_order full-set contract). The permutation check raises
        before any write, so a bad payload can never disturb the stored
        order, and catches every failure shape structurally - unknown,
        missing, extra, duplicate. Positions are rewritten 0..n-1 in one
        atomic block; ordering never assumes contiguity. No row locks:
        reorder is rare and worst case last-write-wins; a stale concurrent
        create lands a duplicate position, which the id tiebreak resolves
        deterministically. Every rewritten row is audit-stamped (the move
        precedent): bulk_update bypasses save(), so the auto_now stamp is
        written explicitly.
        """
        rows = list(Bookmark.objects.for_workspace(workspace_id).filter(user=user).order_by('position', 'id'))
        if len(ids) != len(rows) or set(ids) != {row.id for row in rows}:
            raise BookmarkOrderMismatchError()
        row_by_id = {row.id: row for row in rows}
        now = timezone.now()
        for position, bookmark_id in enumerate(ids):
            row = row_by_id[bookmark_id]
            row.position = position
            row.updated_by = user
            row.updated_at = now
        Bookmark.objects.bulk_update(rows, ['position', 'updated_by', 'updated_at'])
        return BookmarkService.list(user, workspace_id)

    @staticmethod
    @db_transaction.atomic
    def delete(user, workspace_id: int, bookmark_id: int) -> None:
        """Delete a bookmark. Positions stay sparse - nothing is renumbered."""
        bookmark = BookmarkService.get(user, workspace_id, bookmark_id)
        bookmark.delete()
