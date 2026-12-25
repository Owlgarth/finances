"""Business logic for the favorites app (personal transaction templates)."""

from django.db import transaction as db_transaction
from django.db.models import Max, Q
from django.utils.translation import gettext as _

from accounts.models import Account
from categories.models import Category
from common.exceptions import ValidationError
from favorites.exceptions import (
    FavoriteAccountNotFoundError,
    FavoriteCategoryNotFoundError,
    FavoriteDuplicateNameError,
    FavoriteNotFoundError,
)
from favorites.models import TransactionFavorite
from favorites.schemas import FavoriteCreate, FavoriteUpdate


class FavoriteService:
    @staticmethod
    def _next_position(user, workspace_id: int) -> int:
        """Position for a new favorite: append at the end of the user's own list (0 first)."""
        current_max = TransactionFavorite.objects.filter(user=user, workspace_id=workspace_id).aggregate(
            Max('position')
        )['position__max']
        return 0 if current_max is None else current_max + 1

    @staticmethod
    def _check_ci_duplicate(user, workspace_id: int, name: str, exclude_id: int | None = None) -> None:
        queryset = TransactionFavorite.objects.filter(user=user, workspace_id=workspace_id, name__iexact=name)
        if exclude_id is not None:
            queryset = queryset.exclude(id=exclude_id)
        if queryset.exists():
            raise FavoriteDuplicateNameError()

    @staticmethod
    def _resolve_account(workspace_id: int, account_id: int | None, stored_id: int | None = None) -> Account | None:
        """Resolve the account reference; None stays None (a favorite needs no account).

        The account must be an ACTIVE row of the workspace - unknown,
        foreign and archived ids all raise the same 404 (the bookmark
        budget-lookup precedent: a reference is indistinguishable from a
        missing row). A favorite whose account is archived LATER keeps the
        reference, also when it is edited (`stored_id`).
        """
        if account_id is None:
            return None
        account = Account.objects.for_workspace(workspace_id).filter(id=account_id).first()
        if not account or (account.is_archived and account.id != stored_id):
            raise FavoriteAccountNotFoundError()
        return account

    @staticmethod
    def _resolve_category(workspace_id: int, category_id: int | None, stored_id: int | None = None) -> Category | None:
        """Resolve the category reference; None stays None (same rules as the account)."""
        if category_id is None:
            return None
        category = Category.objects.for_workspace(workspace_id).select_related('budget').filter(id=category_id).first()
        if not category or (category.is_archived and category.id != stored_id):
            raise FavoriteCategoryNotFoundError()
        return category

    @staticmethod
    def get(user, workspace_id: int, favorite_id: int) -> TransactionFavorite:
        """Get one of the user's own favorites in the workspace (404 otherwise).

        The user filter IS the isolation: another member's row - and the
        same user's row in another workspace - is indistinguishable from a
        missing one.
        """
        favorite = (
            TransactionFavorite.objects.for_workspace(workspace_id)
            .select_related('account', 'category__budget')
            .filter(user=user, id=favorite_id)
            .first()
        )
        if not favorite:
            raise FavoriteNotFoundError()
        return favorite

    @staticmethod
    def list(user, workspace_id: int) -> 'list[TransactionFavorite]':
        # NOTE: the annotation is quoted - `list` is shadowed by the staticmethod
        # above inside this class body (categories/services.py precedent).
        """List the user's own favorites, in (position, id) order."""
        return list(
            TransactionFavorite.objects.for_workspace(workspace_id)
            .filter(user=user)
            .select_related('account', 'category__budget')
            .order_by('position', 'id')
        )

    @staticmethod
    @db_transaction.atomic
    def create(user, workspace_id: int, data: FavoriteCreate) -> TransactionFavorite:
        """Create a favorite (refs validated, CI-unique name, next position)."""
        account = FavoriteService._resolve_account(workspace_id, data.account_id)
        category = FavoriteService._resolve_category(workspace_id, data.category_id)
        FavoriteService._check_ci_duplicate(user, workspace_id, data.name)

        return TransactionFavorite.objects.create(
            workspace_id=workspace_id,
            user=user,
            name=data.name,
            type=data.type,
            description=data.description,
            amount=data.amount,
            account=account,
            category=category,
            note=data.note,
            position=FavoriteService._next_position(user, workspace_id),
            created_by=user,
            updated_by=user,
        )

    @staticmethod
    @db_transaction.atomic
    def update(user, workspace_id: int, favorite_id: int, data: FavoriteUpdate) -> TransactionFavorite:
        """Full-replace update of every editable field.

        Refs are re-validated on every update; an explicitly-null reference
        clears. All fields are direct assignments, so an omitted key stores
        the schema default (None) - it CLEARS the field; that is the
        documented full-replace behavior, pinned by test. Position is not
        editable here - the move endpoint is.
        """
        favorite = FavoriteService.get(user, workspace_id, favorite_id)

        account = FavoriteService._resolve_account(workspace_id, data.account_id, favorite.account_id)
        category = FavoriteService._resolve_category(workspace_id, data.category_id, favorite.category_id)
        if data.name.lower() != favorite.name.lower():
            FavoriteService._check_ci_duplicate(user, workspace_id, data.name, exclude_id=favorite_id)

        favorite.name = data.name
        favorite.type = data.type
        favorite.description = data.description
        favorite.amount = data.amount
        favorite.account = account
        favorite.category = category
        favorite.note = data.note
        favorite.updated_by = user
        favorite.save()
        return favorite

    @staticmethod
    @db_transaction.atomic
    def move(user, workspace_id: int, favorite_id: int, direction: str) -> TransactionFavorite:
        """Swap the favorite with its adjacent neighbor in the (position, id) ordering.

        That ordering is the FULL own-favorite list - the same ordering
        list() returns. Moving past either end is a documented no-op
        returning the favorite unchanged (the manage UI disables the
        boundary chevron; the server degrades gracefully).

        Both rows are locked in ascending id order (categories merge
        precedent) so concurrent moves over the same pair can never
        deadlock, and the post-lock len() check surfaces a concurrent
        delete as a domain 404 instead of a 500.
        """
        if direction not in ('up', 'down'):
            raise ValidationError(_('direction must be one of: up, down'))

        favorite = FavoriteService.get(user, workspace_id, favorite_id)

        own = TransactionFavorite.objects.for_workspace(workspace_id).filter(user=user)
        if direction == 'up':
            neighbor = (
                own.filter(Q(position__lt=favorite.position) | Q(position=favorite.position, id__lt=favorite.id))
                .order_by('-position', '-id')
                .first()
            )
        else:
            neighbor = (
                own.filter(Q(position__gt=favorite.position) | Q(position=favorite.position, id__gt=favorite.id))
                .order_by('position', 'id')
                .first()
            )
        if neighbor is None:
            return favorite

        # Serialize concurrent moves touching either row: lock both in id
        # order and re-verify both still exist (a concurrent request may have
        # deleted the neighbor while this one waited). Must materialize via
        # list(): .count() compiles to an aggregate query, from which Django
        # silently strips FOR UPDATE (Postgres forbids it), acquiring no
        # locks at all.
        locked = list(
            TransactionFavorite.objects.select_for_update().filter(id__in=[favorite.id, neighbor.id]).order_by('id')
        )
        if len(locked) != 2:
            raise FavoriteNotFoundError()
        locked_by_id = {row.id: row for row in locked}
        current = locked_by_id[favorite.id]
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
    def delete(user, workspace_id: int, favorite_id: int) -> None:
        """Delete a favorite. Positions stay sparse - nothing is renumbered."""
        favorite = FavoriteService.get(user, workspace_id, favorite_id)
        favorite.delete()
