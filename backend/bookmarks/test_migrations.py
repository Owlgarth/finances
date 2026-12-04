"""Migration round-trip for the pinned rename (D73).

The is_pinned derivation runs while is_archived still exists, so proving it
needs committed DDL: a TransactionTestCase (the receipts exemplar). Unlike
TestCase it truncates EVERY table after each test - including the tables the
session-scoped conftest fixtures seed once - so tearDownClass re-seeds them
for the classes that follow. Keep this class at one test, and never rely in
it on rows another test created.
"""

from django.core.management import call_command
from django.db import connection
from django.db.migrations.recorder import MigrationRecorder
from django.test import TransactionTestCase

from bookmarks.models import Bookmark
from common.tests.mixins import AuthMixin


class TestBookmarkPinnedMigration(AuthMixin, TransactionTestCase):
    """Existing bookmarks keep their sidebar visibility through the migration.

    D73 done criterion: the sidebar showed active, non-archived rows, and
    is_pinned after the migration is exactly that set. The rename carries
    is_active's data into is_pinned; the data pass unpins archived rows.
    """

    UNAPPLY_TO = '0001_initial'

    @classmethod
    def tearDownClass(cls):
        call_command('seed_currencies', verbosity=0)
        call_command('seed_legal_documents', verbosity=0)
        super().tearDownClass()

    def _insert_legacy_row(self, name: str, is_active: bool, is_archived: bool) -> None:
        # Raw SQL: at the 0001 state the table has is_active/is_archived and
        # no is_pinned/account - columns the current model cannot write.
        # kind='transactions' keeps the insert inside the 0001 constraints
        # (a budget-kind row would need a budget + currency).
        with connection.cursor() as cursor:
            cursor.execute(
                'INSERT INTO bookmarks '
                '(workspace_id, user_id, kind, name, position, is_active, is_archived, params, created_at) '
                "VALUES (%s, %s, 'transactions', %s, 0, %s, %s, '{}', NOW())",
                [self.workspace.id, self.user.id, name, is_active, is_archived],
            )

    def test_migration_preserves_sidebar_visibility(self):
        call_command('migrate', 'bookmarks', self.UNAPPLY_TO, verbosity=0)
        applied = [name for app, name in MigrationRecorder(connection).applied_migrations() if app == 'bookmarks']
        # Not vacuous: the test really went back to the pre-pinned state.
        self.assertEqual(max(applied), self.UNAPPLY_TO)

        # Every (is_active, is_archived) combination the old model allowed.
        self._insert_legacy_row('Active', True, False)
        self._insert_legacy_row('Deactivated', False, False)
        self._insert_legacy_row('Archived', True, True)
        self._insert_legacy_row('Hidden', False, True)

        call_command('migrate', 'bookmarks', verbosity=0)

        pinned_by_name = dict(Bookmark.objects.values_list('name', 'is_pinned'))
        # Sidebar-visible before = active and not archived = pinned after,
        # exactly; every other row unpins.
        self.assertEqual(
            pinned_by_name,
            {'Active': True, 'Deactivated': False, 'Archived': False, 'Hidden': False},
        )
