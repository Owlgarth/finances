"""Service- and API-level tests for the favorites app (personal templates)."""

from decimal import Decimal

from django.test import TestCase
from pydantic import ValidationError as PydanticValidationError

from accounts.factories import AccountFactory
from budgeting.factories import BudgetFactory
from categories.factories import CategoryFactory
from common.auth import create_access_token
from common.exceptions import ValidationError
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from favorites.exceptions import (
    FavoriteAccountNotFoundError,
    FavoriteCategoryNotFoundError,
    FavoriteDuplicateNameError,
    FavoriteNotFoundError,
)
from favorites.factories import TransactionFavoriteFactory
from favorites.models import TransactionFavorite
from favorites.schemas import FavoriteCreate, FavoriteMove, FavoriteOut, FavoriteUpdate
from favorites.services import FavoriteService
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory


class FavoriteTestCase(AuthMixin, APIClientMixin, TestCase):
    """Base: one workspace with an account and a category for the caller."""

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace, name='Main budget')
        self.account = AccountFactory(workspace=self.workspace, name='Main')
        self.category = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Food')

    def _create_data(self, **overrides) -> FavoriteCreate:
        payload = {
            'name': 'Morning coffee',
            'type': 'expense',
            'description': 'Coffee',
            'amount': Decimal('4.50'),
            'account_id': self.account.id,
            'category_id': self.category.id,
            'note': 'Oat milk',
        }
        payload.update(overrides)
        return FavoriteCreate(**payload)


class TestFavoriteSchemaTests(FavoriteTestCase):
    """Schema-level validation (the shape Django Ninja 422s before any DB hit)."""

    def _payload(self, **overrides) -> dict:
        payload = {
            'name': 'Morning coffee',
            'type': 'expense',
            'description': 'Coffee',
            'amount': '4.50',
            'account_id': self.account.id,
            'category_id': self.category.id,
            'note': 'Oat milk',
        }
        payload.update(overrides)
        return payload

    def test_name_is_trimmed(self):
        self.assertEqual(FavoriteCreate(**self._payload(name='  Coffee  ')).name, 'Coffee')

    def test_name_whitespace_only_rejected(self):
        with self.assertRaises(PydanticValidationError):
            FavoriteCreate(**self._payload(name='   '))

    def test_name_longer_than_100_rejected(self):
        with self.assertRaises(PydanticValidationError):
            FavoriteCreate(**self._payload(name='x' * 101))

    def test_description_is_trimmed(self):
        self.assertEqual(FavoriteCreate(**self._payload(description='  Latte  ')).description, 'Latte')

    def test_description_whitespace_only_rejected(self):
        with self.assertRaises(PydanticValidationError):
            FavoriteCreate(**self._payload(description='   '))

    def test_description_longer_than_500_rejected(self):
        with self.assertRaises(PydanticValidationError):
            FavoriteCreate(**self._payload(description='x' * 501))

    def test_type_allowlist(self):
        self.assertEqual(FavoriteCreate(**self._payload(type='income')).type, 'income')
        with self.assertRaises(PydanticValidationError):
            FavoriteCreate(**self._payload(type='transfer'))

    def test_amount_must_be_positive(self):
        # gt=0: zero and negatives are schema 422s; None stays None.
        self.assertIsNone(FavoriteCreate(**self._payload(amount=None)).amount)
        for bad in (0, Decimal('-5.00')):
            with self.assertRaises(PydanticValidationError):
                FavoriteCreate(**self._payload(amount=bad))

    def test_note_length_cap(self):
        self.assertEqual(FavoriteCreate(**self._payload(note='x' * 2000)).note, 'x' * 2000)
        with self.assertRaises(PydanticValidationError):
            FavoriteCreate(**self._payload(note='x' * 2001))

    def test_move_direction_allowlist(self):
        self.assertEqual(FavoriteMove(direction='up').direction, 'up')
        with self.assertRaises(PydanticValidationError):
            FavoriteMove(direction='sideways')

    def test_out_reads_joined_names_from_fks(self):
        favorite = TransactionFavoriteFactory(
            user=self.user,
            workspace=self.workspace,
            account=self.account,
            category=self.category,
            name='Joined',
        )
        data = FavoriteOut.model_validate(favorite)
        self.assertEqual(data.account_name, self.account.name)
        self.assertEqual(data.category_name, self.category.name)
        self.assertEqual(data.budget_id, self.budget.id)
        self.assertEqual(data.amount, favorite.amount)


class TestCreateFavorite(FavoriteTestCase):
    def test_create_favorite(self):
        favorite = FavoriteService.create(self.user, self.workspace.id, self._create_data())
        self.assertEqual(favorite.name, 'Morning coffee')
        self.assertEqual(favorite.type, 'expense')
        self.assertEqual(favorite.description, 'Coffee')
        self.assertEqual(favorite.amount, Decimal('4.50'))
        self.assertEqual(favorite.account_id, self.account.id)
        self.assertEqual(favorite.category_id, self.category.id)
        self.assertEqual(favorite.note, 'Oat milk')
        self.assertEqual(favorite.position, 0)

    def test_create_appends_at_next_position(self):
        FavoriteService.create(self.user, self.workspace.id, self._create_data())
        second = FavoriteService.create(self.user, self.workspace.id, self._create_data(name='Second'))
        self.assertEqual(second.position, 1)

    def test_create_amount_none_stays_none(self):
        # A favorite's amount is never defaulted from anything - None stays None.
        favorite = FavoriteService.create(self.user, self.workspace.id, self._create_data(amount=None))
        self.assertIsNone(favorite.amount)

    def test_create_without_refs(self):
        favorite = FavoriteService.create(
            self.user, self.workspace.id, self._create_data(account_id=None, category_id=None)
        )
        self.assertIsNone(favorite.account_id)
        self.assertIsNone(favorite.category_id)

    def test_create_duplicate_name_ci_rejected(self):
        FavoriteService.create(self.user, self.workspace.id, self._create_data())
        with self.assertRaises(FavoriteDuplicateNameError):
            FavoriteService.create(self.user, self.workspace.id, self._create_data(name='MORNING COFFEE'))

    def test_create_account_from_other_workspace_rejected(self):
        foreign = AccountFactory(name='Elsewhere')
        with self.assertRaises(FavoriteAccountNotFoundError):
            FavoriteService.create(self.user, self.workspace.id, self._create_data(account_id=foreign.id))

    def test_create_archived_account_rejected(self):
        archived = AccountFactory(workspace=self.workspace, name='Old', is_archived=True)
        with self.assertRaises(FavoriteAccountNotFoundError):
            FavoriteService.create(self.user, self.workspace.id, self._create_data(account_id=archived.id))

    def test_create_category_from_other_workspace_rejected(self):
        foreign = CategoryFactory(name='Elsewhere')
        with self.assertRaises(FavoriteCategoryNotFoundError):
            FavoriteService.create(self.user, self.workspace.id, self._create_data(category_id=foreign.id))

    def test_create_archived_category_rejected(self):
        archived = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Old', is_archived=True)
        with self.assertRaises(FavoriteCategoryNotFoundError):
            FavoriteService.create(self.user, self.workspace.id, self._create_data(category_id=archived.id))

    def test_create_same_name_allowed_for_other_member(self):
        # The CI unique constraint is per (user, workspace): another member
        # may use the same name.
        other = UserFactory(current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=other, role='member')
        FavoriteService.create(self.user, self.workspace.id, self._create_data())
        twin = FavoriteService.create(other, self.workspace.id, self._create_data())
        self.assertEqual(twin.name, 'Morning coffee')


class TestGetFavorite(FavoriteTestCase):
    def test_get_returns_own_row_with_joined_refs(self):
        favorite = FavoriteService.create(self.user, self.workspace.id, self._create_data())
        fetched = FavoriteService.get(self.user, self.workspace.id, favorite.id)
        self.assertEqual(fetched.id, favorite.id)
        self.assertEqual(fetched.account.name, self.account.name)
        self.assertEqual(fetched.category.name, self.category.name)

    def test_get_other_user_row_is_404(self):
        favorite = FavoriteService.create(self.user, self.workspace.id, self._create_data())
        other = UserFactory(current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=other, role='member')
        with self.assertRaises(FavoriteNotFoundError):
            FavoriteService.get(other, self.workspace.id, favorite.id)

    def test_get_same_user_other_workspace_is_404(self):
        favorite = FavoriteService.create(self.user, self.workspace.id, self._create_data())
        other_workspace = WorkspaceFactory()
        WorkspaceMemberFactory(workspace=other_workspace, user=self.user, role='member')
        with self.assertRaises(FavoriteNotFoundError):
            FavoriteService.get(self.user, other_workspace.id, favorite.id)


class TestListFavorites(FavoriteTestCase):
    def test_list_returns_own_rows_in_position_order(self):
        first = TransactionFavoriteFactory(user=self.user, workspace=self.workspace, position=1, name='First')
        second = TransactionFavoriteFactory(user=self.user, workspace=self.workspace, position=0, name='Second')
        third = TransactionFavoriteFactory(user=self.user, workspace=self.workspace, position=1, name='Third')
        favorites = FavoriteService.list(self.user, self.workspace.id)
        # (position, id) ordering: Second (0), then the position-1 pair by id.
        self.assertEqual([f.id for f in favorites], [second.id, first.id, third.id])

    def test_list_excludes_other_members_rows(self):
        other = UserFactory(current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=other, role='member')
        TransactionFavoriteFactory(user=other, workspace=self.workspace, name='Theirs')
        FavoriteService.create(self.user, self.workspace.id, self._create_data())
        favorites = FavoriteService.list(self.user, self.workspace.id)
        self.assertEqual([f.name for f in favorites], ['Morning coffee'])


class TestUpdateFavorite(FavoriteTestCase):
    def setUp(self):
        super().setUp()
        self.favorite = FavoriteService.create(self.user, self.workspace.id, self._create_data())

    def _update_data(self, **overrides) -> FavoriteUpdate:
        payload = {
            'name': 'Updated coffee',
            'type': 'income',
            'description': 'Updated',
            'amount': Decimal('9.00'),
            'account_id': self.account.id,
            'category_id': self.category.id,
            'note': 'Updated note',
        }
        payload.update(overrides)
        return FavoriteUpdate(**payload)

    def test_update_full_replace(self):
        updated = FavoriteService.update(self.user, self.workspace.id, self.favorite.id, self._update_data())
        self.assertEqual(updated.name, 'Updated coffee')
        self.assertEqual(updated.type, 'income')
        self.assertEqual(updated.description, 'Updated')
        self.assertEqual(updated.amount, Decimal('9.00'))
        self.assertEqual(updated.note, 'Updated note')

    def test_update_omitted_note_clears(self):
        # Full-replace semantics: an absent key stores the schema default
        # (None) - it CLEARS the field.
        updated = FavoriteService.update(
            self.user,
            self.workspace.id,
            self.favorite.id,
            self._update_data(note=None),
        )
        self.assertIsNone(updated.note)

    def test_update_null_account_clears(self):
        updated = FavoriteService.update(
            self.user, self.workspace.id, self.favorite.id, self._update_data(account_id=None)
        )
        self.assertIsNone(updated.account_id)

    def test_update_null_category_clears(self):
        updated = FavoriteService.update(
            self.user, self.workspace.id, self.favorite.id, self._update_data(category_id=None)
        )
        self.assertIsNone(updated.category_id)

    def test_update_refs_revalidated(self):
        foreign = AccountFactory(name='Elsewhere')
        with self.assertRaises(FavoriteAccountNotFoundError):
            FavoriteService.update(
                self.user, self.workspace.id, self.favorite.id, self._update_data(account_id=foreign.id)
            )

    def test_update_name_clash_rejected(self):
        FavoriteService.create(self.user, self.workspace.id, self._create_data(name='Tea'))
        with self.assertRaises(FavoriteDuplicateNameError):
            FavoriteService.update(self.user, self.workspace.id, self.favorite.id, self._update_data(name='tea'))

    def test_update_own_name_case_change_allowed(self):
        updated = FavoriteService.update(
            self.user, self.workspace.id, self.favorite.id, self._update_data(name='MORNING COFFEE')
        )
        self.assertEqual(updated.name, 'MORNING COFFEE')


class TestMoveFavorite(FavoriteTestCase):
    def setUp(self):
        super().setUp()
        self.first = self._row(position=0, name='First')
        self.middle = self._row(position=1, name='Middle')
        self.last = self._row(position=2, name='Last')

    def _row(self, position: int, name: str) -> TransactionFavorite:
        return TransactionFavoriteFactory(
            user=self.user,
            workspace=self.workspace,
            position=position,
            name=name,
        )

    def _ordered_ids(self) -> list[int]:
        return [favorite.id for favorite in FavoriteService.list(self.user, self.workspace.id)]

    def test_move_down_swaps_with_next(self):
        FavoriteService.move(self.user, self.workspace.id, self.middle.id, 'down')
        self.assertEqual(self._ordered_ids(), [self.first.id, self.last.id, self.middle.id])

    def test_move_up_swaps_with_previous(self):
        FavoriteService.move(self.user, self.workspace.id, self.last.id, 'up')
        self.assertEqual(self._ordered_ids(), [self.first.id, self.last.id, self.middle.id])

    def test_move_up_at_first_boundary_is_noop_returning_the_row(self):
        returned = FavoriteService.move(self.user, self.workspace.id, self.first.id, 'up')
        self.assertEqual(returned.id, self.first.id)
        self.assertEqual(self._ordered_ids(), [self.first.id, self.middle.id, self.last.id])
        self.first.refresh_from_db()
        self.assertEqual(self.first.position, 0)

    def test_move_down_at_last_boundary_is_noop_returning_the_row(self):
        returned = FavoriteService.move(self.user, self.workspace.id, self.last.id, 'down')
        self.assertEqual(returned.id, self.last.id)
        self.assertEqual(self._ordered_ids(), [self.first.id, self.middle.id, self.last.id])

    def test_move_leaves_other_rows_untouched(self):
        FavoriteService.move(self.user, self.workspace.id, self.middle.id, 'down')
        self.first.refresh_from_db()
        self.assertEqual(self.first.position, 0)

    def test_move_with_equal_positions_renormalizes_pair(self):
        # Two rows sharing the sparse default 0: order falls to id, and a move
        # must not no-op - the pair is re-normalized so the moved row comes
        # first. Both rows are a second user's so the pair is isolated (this
        # class's setUp rows would otherwise sit between them in the shared
        # (position, id) ordering).
        other = UserFactory(current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=other, role='member')
        low = TransactionFavoriteFactory(user=other, workspace=self.workspace, position=0, name='Low id')
        high = TransactionFavoriteFactory(user=other, workspace=self.workspace, position=0, name='High id')
        # low.id < high.id (creation order): initial (position, id) order is low, high.

        # Moving high up re-normalizes: high (the post-move first row) keeps
        # the shared position, low lands right after it.
        FavoriteService.move(other, self.workspace.id, high.id, 'up')
        low.refresh_from_db()
        high.refresh_from_db()
        self.assertEqual((high.position, low.position), (0, 1))

        # Reset the collision, then move low down: high (the post-move first
        # row) keeps the shared position, low lands right after it - the
        # down-direction mirror of the branch above.
        TransactionFavorite.objects.filter(id__in=[low.id, high.id]).update(position=0)
        FavoriteService.move(other, self.workspace.id, low.id, 'down')
        low.refresh_from_db()
        high.refresh_from_db()
        self.assertEqual((low.position, high.position), (1, 0))

    def test_move_neighbor_lookup_uses_position_then_id(self):
        # A tie row shares position 0 with `first`: its up-neighbor is the
        # smaller-id row, not the position-1 row.
        tie = self._row(position=0, name='Tie')
        FavoriteService.move(self.user, self.workspace.id, tie.id, 'up')
        self.assertEqual(self._ordered_ids()[:2], [tie.id, self.first.id])

    def test_move_other_user_rejected(self):
        other = UserFactory()
        with self.assertRaises(FavoriteNotFoundError):
            FavoriteService.move(other, self.workspace.id, self.middle.id, 'up')

    def test_move_rejects_unknown_direction(self):
        with self.assertRaises(ValidationError):
            FavoriteService.move(self.user, self.workspace.id, self.middle.id, 'sideways')


class TestDeleteFavorite(FavoriteTestCase):
    def test_delete_removes_row(self):
        favorite = FavoriteService.create(self.user, self.workspace.id, self._create_data())
        FavoriteService.delete(self.user, self.workspace.id, favorite.id)
        self.assertFalse(TransactionFavorite.objects.filter(id=favorite.id).exists())

    def test_delete_other_user_row_is_404(self):
        favorite = FavoriteService.create(self.user, self.workspace.id, self._create_data())
        other = UserFactory(current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=other, role='member')
        with self.assertRaises(FavoriteNotFoundError):
            FavoriteService.delete(other, self.workspace.id, favorite.id)
        self.assertTrue(TransactionFavorite.objects.filter(id=favorite.id).exists())


class TestFavoriteCleanup(TestCase):
    """on_delete facts: SET_NULL references clear and the row survives; the user FK cascades."""

    def test_deleting_account_nulls_reference_and_row_survives(self):
        account = AccountFactory(name='Main')
        favorite = TransactionFavoriteFactory(account=account, workspace=account.workspace)
        account.delete()
        favorite.refresh_from_db()
        self.assertIsNone(favorite.account_id)
        self.assertTrue(TransactionFavorite.objects.filter(id=favorite.id).exists())

    def test_deleting_category_nulls_reference_and_row_survives(self):
        category = CategoryFactory(name='Food')
        favorite = TransactionFavoriteFactory(category=category, workspace=category.workspace)
        category.delete()
        favorite.refresh_from_db()
        self.assertIsNone(favorite.category_id)
        self.assertTrue(TransactionFavorite.objects.filter(id=favorite.id).exists())

    def test_deleting_user_cascades_rows(self):
        user = UserFactory()
        favorite = TransactionFavoriteFactory(user=user, workspace=user.current_workspace)
        user.delete()
        self.assertFalse(TransactionFavorite.objects.filter(id=favorite.id).exists())


class FavoriteAPITestCase(FavoriteTestCase):
    """Shared fixtures for the favorite endpoint tests.

    Favorites under test are created through the API so positions come from
    the service's next-position helper, exactly like real traffic.
    """

    def _payload(self, name='Morning coffee', **overrides) -> dict:
        payload = {
            'name': name,
            'type': 'expense',
            'description': 'Coffee',
            'amount': '4.50',
            'account_id': self.account.id,
            'category_id': self.category.id,
            'note': 'Oat milk',
        }
        payload.update(overrides)
        return payload

    def _member_in_workspace(self, role='member'):
        """A second user in the SAME workspace, for cross-user isolation probes."""
        other = UserFactory(email='other@example.com', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=other, role=role)
        return other


class TestFavoriteListAPI(FavoriteAPITestCase):
    """GET /api/favorites - all of the current user's favorites, ordered (position, id)."""

    def test_empty_list_for_fresh_user(self):
        data = self.get('/api/favorites', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data, [])

    def test_returns_own_favorites_in_position_order_with_joined_names(self):
        self.post('/api/favorites', self._payload('First'), **self.auth_headers())
        self.assertStatus(201)
        self.post('/api/favorites', self._payload('Second'), **self.auth_headers())
        self.assertStatus(201)

        data = self.get('/api/favorites', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([f['name'] for f in data], ['First', 'Second'])
        self.assertEqual(data[0]['account_name'], self.account.name)
        self.assertEqual(data[0]['category_name'], self.category.name)
        self.assertEqual(data[0]['budget_id'], self.budget.id)
        self.assertEqual(data[0]['position'], 0)
        self.assertEqual(data[1]['position'], 1)

    def test_amount_serializes_as_string_or_null(self):
        self.post('/api/favorites', self._payload('With amount'), **self.auth_headers())
        self.post('/api/favorites', self._payload('Without amount', amount=None), **self.auth_headers())
        data = self.get('/api/favorites', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(Decimal(data[0]['amount']), Decimal('4.50'))
        self.assertIsNone(data[1]['amount'])


class TestFavoriteCreateAPI(FavoriteAPITestCase):
    """POST /api/favorites."""

    def test_create_returns_full_body(self):
        data = self.post('/api/favorites', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['name'], 'Morning coffee')
        self.assertEqual(data['type'], 'expense')
        self.assertEqual(data['description'], 'Coffee')
        self.assertEqual(Decimal(data['amount']), Decimal('4.50'))
        self.assertEqual(data['account_id'], self.account.id)
        self.assertEqual(data['account_name'], self.account.name)
        self.assertEqual(data['category_id'], self.category.id)
        self.assertEqual(data['category_name'], self.category.name)
        self.assertEqual(data['budget_id'], self.budget.id)
        self.assertEqual(data['note'], 'Oat milk')
        self.assertEqual(data['position'], 0)

    def test_create_duplicate_name_400(self):
        self.post('/api/favorites', self._payload('Coffee'), **self.auth_headers())
        self.assertStatus(201)
        data = self.post('/api/favorites', self._payload('COFFEE'), **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(data['code'], 'duplicate_name')

    def test_create_foreign_account_404(self):
        foreign = AccountFactory(name='Elsewhere')
        data = self.post('/api/favorites', self._payload(account_id=foreign.id), **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(data['detail'], 'Account not found in this workspace')
        self.assertEqual(data['code'], 'account_not_found')

    def test_create_foreign_category_404(self):
        foreign = CategoryFactory(name='Elsewhere')
        data = self.post('/api/favorites', self._payload(category_id=foreign.id), **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(data['detail'], 'Category not found in this workspace')
        self.assertEqual(data['code'], 'category_not_found')

    def test_create_schema_violations_are_422(self):
        for bad in (
            self._payload(amount=0),
            self._payload(amount=-5),
            self._payload(name='   '),
            self._payload(type='transfer'),
        ):
            self.post('/api/favorites', bad, **self.auth_headers())
            self.assertStatus(422)


class TestFavoriteUpdateAPI(FavoriteAPITestCase):
    """PUT /api/favorites/{id} - full replace."""

    def test_full_replace(self):
        created = self.post('/api/favorites', self._payload(), **self.auth_headers())
        data = self.put(
            f'/api/favorites/{created["id"]}',
            {
                'name': 'Renamed',
                'type': 'income',
                'description': 'Updated',
                'amount': '9.00',
                'account_id': None,
                'category_id': None,
                'note': None,
            },
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Renamed')
        self.assertEqual(data['type'], 'income')
        self.assertEqual(Decimal(data['amount']), Decimal('9.00'))
        self.assertIsNone(data['account_id'])
        self.assertIsNone(data['category_id'])

    def test_omitted_note_clears(self):
        created = self.post('/api/favorites', self._payload(), **self.auth_headers())
        data = self.put(
            f'/api/favorites/{created["id"]}',
            {'name': 'Renamed', 'description': 'Updated'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertIsNone(data['note'])

    def test_duplicate_name_400(self):
        self.post('/api/favorites', self._payload('Tea'), **self.auth_headers())
        created = self.post('/api/favorites', self._payload('Coffee'), **self.auth_headers())
        data = self.put(
            f'/api/favorites/{created["id"]}',
            {'name': 'tea', 'description': 'Coffee'},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'duplicate_name')

    def test_foreign_favorite_404(self):
        other = self._member_in_workspace()
        foreign = TransactionFavoriteFactory(user=other, workspace=self.workspace, name='Theirs')
        self.put(
            f'/api/favorites/{foreign.id}',
            {'name': 'Hijack', 'description': 'Hijack'},
            **self.auth_headers(),
        )
        self.assertStatus(404)


class TestFavoriteMoveAPI(FavoriteAPITestCase):
    """POST /api/favorites/{id}/move."""

    def test_move_down_swaps(self):
        first = self.post('/api/favorites', self._payload('First'), **self.auth_headers())
        second = self.post('/api/favorites', self._payload('Second'), **self.auth_headers())
        self.post(f'/api/favorites/{first["id"]}/move', {'direction': 'down'}, **self.auth_headers())
        self.assertStatus(200)
        listing = self.get('/api/favorites', **self.auth_headers())
        self.assertEqual([f['id'] for f in listing], [second['id'], first['id']])

    def test_boundary_noop_returns_row(self):
        first = self.post('/api/favorites', self._payload('First'), **self.auth_headers())
        data = self.post(f'/api/favorites/{first["id"]}/move', {'direction': 'up'}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['id'], first['id'])
        listing = self.get('/api/favorites', **self.auth_headers())
        self.assertEqual([f['id'] for f in listing], [first['id']])

    def test_other_members_row_404(self):
        other = self._member_in_workspace()
        foreign = TransactionFavoriteFactory(user=other, workspace=self.workspace, name='Theirs')
        self.post(f'/api/favorites/{foreign.id}/move', {'direction': 'up'}, **self.auth_headers())
        self.assertStatus(404)


class TestFavoriteDeleteAPI(FavoriteAPITestCase):
    """DELETE /api/favorites/{id}."""

    def test_delete_returns_204_and_removes_row(self):
        created = self.post('/api/favorites', self._payload(), **self.auth_headers())
        self.delete(f'/api/favorites/{created["id"]}', **self.auth_headers())
        self.assertStatus(204)
        self.assertFalse(TransactionFavorite.objects.filter(id=created['id']).exists())

    def test_other_members_row_404(self):
        other = self._member_in_workspace()
        foreign = TransactionFavoriteFactory(user=other, workspace=self.workspace, name='Theirs')
        self.delete(f'/api/favorites/{foreign.id}', **self.auth_headers())
        self.assertStatus(404)
        self.assertTrue(TransactionFavorite.objects.filter(id=foreign.id).exists())


class TestFavoriteViewerRoleAPI(FavoriteAPITestCase):
    """Favorites are personal: viewers have full CRUD on their own rows (no role gate)."""

    user_role = 'viewer'

    def test_viewer_full_lifecycle(self):
        data = self.post('/api/favorites', self._payload('Viewer fav'), **self.auth_headers())
        self.assertStatus(201)
        favorite_id = data['id']

        data = self.get('/api/favorites', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([f['name'] for f in data], ['Viewer fav'])

        data = self.put(
            f'/api/favorites/{favorite_id}',
            {'name': 'Renamed', 'description': 'Updated'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Renamed')

        self.post(f'/api/favorites/{favorite_id}/move', {'direction': 'down'}, **self.auth_headers())
        self.assertStatus(200)

        self.delete(f'/api/favorites/{favorite_id}', **self.auth_headers())
        self.assertStatus(204)


class TestFavoriteMemberIsolationAPI(FavoriteAPITestCase):
    """One user's favorites are never visible to another member of the same workspace."""

    def test_other_members_rows_invisible_and_unreachable(self):
        mine = self.post('/api/favorites', self._payload('Mine'), **self.auth_headers())
        self.assertStatus(201)
        other = self._member_in_workspace()
        foreign = TransactionFavoriteFactory(user=other, workspace=self.workspace, name='Theirs')

        # The list carries only the caller's own rows.
        data = self.get('/api/favorites', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([f['id'] for f in data], [mine['id']])

        # By id, another member's row is 404 on every endpoint.
        self.put(
            f'/api/favorites/{foreign.id}',
            {'name': 'Hijack', 'description': 'Hijack'},
            **self.auth_headers(),
        )
        self.assertStatus(404)
        self.post(f'/api/favorites/{foreign.id}/move', {'direction': 'up'}, **self.auth_headers())
        self.assertStatus(404)
        self.delete(f'/api/favorites/{foreign.id}', **self.auth_headers())
        self.assertStatus(404)
        self.assertTrue(TransactionFavorite.objects.filter(id=foreign.id).exists())

    def test_caller_rows_invisible_to_the_other_member(self):
        mine = self.post('/api/favorites', self._payload('Mine'), **self.auth_headers())
        self.assertStatus(201)
        other = self._member_in_workspace()
        other_token = create_access_token(other)
        other_headers = {'HTTP_AUTHORIZATION': f'Bearer {other_token}'}

        data = self.get('/api/favorites', **other_headers)
        self.assertStatus(200)
        self.assertEqual(data, [])

        self.put(
            f'/api/favorites/{mine["id"]}',
            {'name': 'Hijack', 'description': 'Hijack'},
            **other_headers,
        )
        self.assertStatus(404)
        self.assertTrue(TransactionFavorite.objects.filter(id=mine['id']).exists())

    def test_same_user_other_workspace_rows_invisible_and_unreachable(self):
        other_workspace = WorkspaceFactory()
        foreign = TransactionFavoriteFactory(user=self.user, workspace=other_workspace, name='Other workspace')

        data = self.get('/api/favorites', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data, [])

        self.delete(f'/api/favorites/{foreign.id}', **self.auth_headers())
        self.assertStatus(404)
        self.assertTrue(TransactionFavorite.objects.filter(id=foreign.id).exists())
