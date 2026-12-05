"""Tests for UserWorkspaceSettingsService: schemas, normalization, PATCH semantics."""

from typing import get_args

from django.test import TestCase
from pydantic import ValidationError as PydanticValidationError

from common.tests.factories import UserFactory
from workspaces.factories import WorkspaceFactory
from workspaces.models import UserWorkspaceSettings
from workspaces.schemas import HomeSectionKey, TransactionsSettingsUpdate, UserWorkspaceSettingsUpdate
from workspaces.services import UserWorkspaceSettingsService

# The pinned fresh shape: every facet null (no preference - architect
# correction 2026-10-27; NOT a 'month' pre-fill on planned.range).
FRESH_SHAPE = {
    'version': 4,
    'planned': {'status': None, 'range': None, 'view': None, 'ordering': None},
    'transactions': {'range': None, 'type': None, 'ordering': None},
    'transfers': {'range': None},
    'calendar': {'view': None, 'layers': None},
    'home': {'sections': None, 'charts': None, 'pinned_category_ids': None},
}


def _make_row(user, workspace, settings, version=1):
    """Seed a settings row directly - the hand-crafted blob IS the fixture."""
    return UserWorkspaceSettings.objects.create(
        workspace=workspace,
        user=user,
        settings=settings,
        version=version,
        created_by=user,
        updated_by=user,
    )


class TestGet(TestCase):
    """get_or_create semantics and the read-never-writes-back rule."""

    def test_get_creates_fresh_row_for_new_user(self):
        user = UserFactory()
        workspace = WorkspaceFactory()

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result, FRESH_SHAPE)
        row = UserWorkspaceSettings.objects.for_workspace(workspace.id).get(user=user)
        self.assertEqual(row.version, 4)
        # Version lives in the column, never inside the stored blob.
        self.assertNotIn('version', row.settings)
        self.assertIsNone(row.settings['planned']['range'])

    def test_get_second_call_returns_stored_row_not_fresh_defaults(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        UserWorkspaceSettingsService.get(user, workspace.id)  # create
        UserWorkspaceSettingsService.update(
            user, workspace.id, UserWorkspaceSettingsUpdate(transfers={'range': 'week'})
        )

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result['transfers'], {'range': 'week'})
        self.assertIsNone(result['planned']['range'])  # untouched page
        self.assertEqual(UserWorkspaceSettings.objects.count(), 1)

    def test_get_does_not_write_back_repairs(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        row = _make_row(user, workspace, settings={'planned': {'status': 'bogus'}, 'dashboard': {'x': 1}})

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertIsNone(result['planned']['status'])
        self.assertNotIn('dashboard', result)
        row.refresh_from_db()
        self.assertEqual(row.settings, {'planned': {'status': 'bogus'}, 'dashboard': {'x': 1}})


class TestUpdatePageReplace(TestCase):
    """PATCH semantics: page-level replace, absent pages untouched."""

    def test_present_page_replaces_whole_subobject(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(
            user,
            workspace,
            settings={
                'planned': {'status': 'done', 'range': 'week', 'view': 'recurring', 'ordering': 'name'},
                'transactions': {'range': 'year', 'type': ['income'], 'ordering': 'amount'},
                'transfers': {'range': 'all'},
            },
        )

        result = UserWorkspaceSettingsService.update(
            user, workspace.id, UserWorkspaceSettingsUpdate(planned={'status': 'pending'})
        )

        self.assertEqual(result['planned'], {'status': 'pending', 'range': None, 'view': None, 'ordering': None})
        self.assertEqual(result['transactions'], {'range': 'year', 'type': ['income'], 'ordering': 'amount'})
        self.assertEqual(result['transfers'], {'range': 'all'})
        row = UserWorkspaceSettings.objects.for_workspace(workspace.id).get(user=user)
        self.assertEqual(row.settings['planned'], {'status': 'pending', 'range': None, 'view': None, 'ordering': None})

    def test_empty_page_object_resets_every_facet(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(
            user,
            workspace,
            settings={'transactions': {'range': 'year', 'type': ['income'], 'ordering': 'amount'}},
        )

        result = UserWorkspaceSettingsService.update(user, workspace.id, UserWorkspaceSettingsUpdate(transactions={}))

        self.assertEqual(result['transactions'], {'range': None, 'type': None, 'ordering': None})

    def test_explicit_null_page_is_noop(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(user, workspace, settings={'transfers': {'range': 'week'}})

        result = UserWorkspaceSettingsService.update(user, workspace.id, UserWorkspaceSettingsUpdate(transfers=None))

        self.assertEqual(result['transfers'], {'range': 'week'})

    def test_update_returns_full_shape(self):
        user = UserFactory()
        workspace = WorkspaceFactory()

        result = UserWorkspaceSettingsService.update(
            user, workspace.id, UserWorkspaceSettingsUpdate(planned={'view': 'recurring'})
        )

        self.assertEqual(set(result), {'version', 'planned', 'transactions', 'transfers', 'calendar', 'home'})
        self.assertEqual(result['version'], 4)

    def test_update_sets_updated_by(self):
        user = UserFactory()
        other = UserFactory()
        workspace = WorkspaceFactory()
        row = _make_row(user, workspace, settings={})
        row.updated_by = other  # observable initial state: someone else touched it last
        row.save(update_fields=['updated_by'])

        UserWorkspaceSettingsService.update(user, workspace.id, UserWorkspaceSettingsUpdate())

        row.refresh_from_db()
        self.assertEqual(row.updated_by, user)

    def test_update_on_newer_version_row_writes_back(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        row = _make_row(user, workspace, settings={'transfers': {'range': 'week'}}, version=5)

        result = UserWorkspaceSettingsService.update(
            user, workspace.id, UserWorkspaceSettingsUpdate(transfers={'range': 'year'})
        )

        self.assertEqual(result['version'], 4)
        row.refresh_from_db()
        self.assertEqual(row.version, 4)
        self.assertEqual(row.settings['transfers'], {'range': 'year'})


class TestTypeNormalization(TestCase):
    """transactions.type: dedupe, empty->null, Literal 422s (schema side)."""

    def test_schema_dedupes_preserving_first_occurrence(self):
        page = TransactionsSettingsUpdate(type=['expense', 'income', 'expense'])
        self.assertEqual(page.type, ['expense', 'income'])

    def test_schema_empty_list_normalizes_to_null(self):
        self.assertIsNone(TransactionsSettingsUpdate(type=[]).type)

    def test_schema_unknown_literal_rejected(self):
        with self.assertRaises(PydanticValidationError):
            TransactionsSettingsUpdate(type=['income', 'bogus'])

    def test_schema_unhashable_member_rejected_not_500(self):
        with self.assertRaises(PydanticValidationError):
            TransactionsSettingsUpdate(type=[{'a': 1}])

    def test_update_type_round_trip(self):
        user = UserFactory()
        workspace = WorkspaceFactory()

        result = UserWorkspaceSettingsService.update(
            user,
            workspace.id,
            UserWorkspaceSettingsUpdate(transactions={'type': ['expense', 'income', 'expense']}),
        )

        self.assertEqual(result['transactions']['type'], ['expense', 'income'])

    def test_update_empty_type_resets_to_null(self):
        user = UserFactory()
        workspace = WorkspaceFactory()

        result = UserWorkspaceSettingsService.update(
            user, workspace.id, UserWorkspaceSettingsUpdate(transactions={'type': []})
        )

        self.assertIsNone(result['transactions']['type'])


class TestCalendarFacet(TestCase):
    """calendar saved-view facet: schema 422s, read normalization, round trip."""

    def test_update_schema_rejects_unknown_view_literal(self):
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(calendar={'view': 'year'})

    def test_update_schema_rejects_unknown_layer_literal(self):
        # The write-side item Literal: an unknown layer in a PATCH is a
        # client bug and must 422 - the read side degrades garbage, the
        # write side rejects it (the transactions.type split).
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(calendar={'layers': ['transactions', 'recurring']})

    def test_update_schema_dedupes_layers_preserving_first_occurrence(self):
        page = UserWorkspaceSettingsUpdate(calendar={'layers': ['forecast', 'planned', 'forecast']})
        self.assertEqual(page.calendar.model_dump()['layers'], ['forecast', 'planned'])

    def test_update_schema_normalizes_empty_layers_to_null(self):
        page = UserWorkspaceSettingsUpdate(calendar={'layers': []})
        self.assertIsNone(page.calendar.model_dump()['layers'])

    def test_update_schema_ignores_unknown_fields_in_calendar_page(self):
        # Pydantic's extra='ignore': an unknown field can never persist
        # (the dump carries only known keys) - the page-model contract.
        page = UserWorkspaceSettingsUpdate(calendar={'view': 'week', 'frobnicate': 'x'})
        self.assertEqual(page.calendar.model_dump(), {'view': 'week', 'layers': None})

    def test_normalize_unknown_view_degrades_to_null(self):
        result = UserWorkspaceSettingsService._normalize_settings({'calendar': {'view': 'fortnight'}})
        self.assertIsNone(result['calendar']['view'])

    def test_normalize_wrong_typed_view_degrades_to_null(self):
        result = UserWorkspaceSettingsService._normalize_settings({'calendar': {'view': 42}})
        self.assertIsNone(result['calendar']['view'])

    def test_normalize_layers_filters_unknown_and_dedupes(self):
        result = UserWorkspaceSettingsService._normalize_settings(
            {'calendar': {'layers': ['forecast', 'bogus', 'forecast', 'transactions', 7]}}
        )
        self.assertEqual(result['calendar']['layers'], ['forecast', 'transactions'])

    def test_normalize_non_list_layers_degrades_to_null(self):
        result = UserWorkspaceSettingsService._normalize_settings({'calendar': {'layers': 'forecast'}})
        self.assertIsNone(result['calendar']['layers'])

    def test_normalize_nothing_known_degrades_to_null(self):
        result = UserWorkspaceSettingsService._normalize_settings({'calendar': {'layers': ['bogus', 7]}})
        self.assertIsNone(result['calendar']['layers'])

    def test_normalize_non_dict_page_degrades_to_all_null(self):
        result = UserWorkspaceSettingsService._normalize_settings({'calendar': 'garbage'})
        self.assertEqual(result['calendar'], {'view': None, 'layers': None})

    def test_normalize_absent_calendar_yields_null_facets(self):
        result = UserWorkspaceSettingsService._normalize_settings({'planned': {'status': 'done'}})
        self.assertEqual(result['calendar'], {'view': None, 'layers': None})

    def test_update_round_trips_view_and_layers(self):
        user = UserFactory()
        workspace = WorkspaceFactory()

        result = UserWorkspaceSettingsService.update(
            user,
            workspace.id,
            UserWorkspaceSettingsUpdate(calendar={'view': 'week', 'layers': ['transactions', 'forecast']}),
        )

        self.assertEqual(result['calendar'], {'view': 'week', 'layers': ['transactions', 'forecast']})
        row = UserWorkspaceSettings.objects.for_workspace(workspace.id).get(user=user)
        self.assertEqual(row.settings['calendar'], {'view': 'week', 'layers': ['transactions', 'forecast']})

    def test_get_on_v3_row_reads_the_calendar_facet_without_writeback(self):
        # The done criterion: a blob written before this task reads with
        # the calendar facet as no preference - the v3 -> v4 upgrade adds
        # the null facet in memory, and reads never write back.
        user = UserFactory()
        workspace = WorkspaceFactory()
        row = _make_row(user, workspace, settings={'transfers': {'range': 'week'}}, version=3)

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result['version'], 4)
        self.assertEqual(result['calendar'], {'view': None, 'layers': None})
        self.assertEqual(result['transfers'], {'range': 'week'})
        row.refresh_from_db()
        self.assertEqual(row.version, 3)
        self.assertNotIn('calendar', row.settings)

    def test_patch_other_page_leaves_calendar_untouched(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        UserWorkspaceSettingsService.update(user, workspace.id, UserWorkspaceSettingsUpdate(calendar={'view': 'day'}))

        UserWorkspaceSettingsService.update(user, workspace.id, UserWorkspaceSettingsUpdate(planned={'status': 'done'}))

        row = UserWorkspaceSettings.objects.for_workspace(workspace.id).get(user=user)
        self.assertEqual(row.settings['calendar'], {'view': 'day', 'layers': None})

    def test_get_fresh_row_carries_the_calendar_facet(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        result = UserWorkspaceSettingsService.get(user, workspace.id)
        self.assertEqual(result['calendar'], {'view': None, 'layers': None})


class TestGarbageDegradationOnRead(TestCase):
    """Stored-blob tolerance: drop unknown keys, degrade garbage to null."""

    def test_unknown_enum_values_degrade_to_null(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(
            user,
            workspace,
            settings={'planned': {'status': 'bogus', 'range': 'fortnight'}},
        )

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertIsNone(result['planned']['status'])
        self.assertIsNone(result['planned']['range'])

    def test_unknown_top_level_key_dropped(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(user, workspace, settings={'dashboard': {'theme': 'dark'}})

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(set(result), {'version', 'planned', 'transactions', 'transfers', 'calendar', 'home'})

    def test_unknown_facet_key_dropped(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(user, workspace, settings={'planned': {'status': 'done', 'frobnicate': 'x'}})

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result['planned'], {'status': 'done', 'range': None, 'view': None, 'ordering': None})

    def test_wrong_typed_facets_degrade_to_null(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(
            user,
            workspace,
            settings={
                'planned': {'status': 42, 'range': True, 'view': ['planned'], 'ordering': 3.5},
                'transactions': {'type': 'income'},
            },
        )

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result['planned'], {'status': None, 'range': None, 'view': None, 'ordering': None})
        self.assertIsNone(result['transactions']['type'])

    def test_non_dict_page_degrades_to_all_null(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(user, workspace, settings={'planned': 'garbage', 'transfers': [1, 2]})

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result['planned'], {'status': None, 'range': None, 'view': None, 'ordering': None})
        self.assertEqual(result['transfers'], {'range': None})

    def test_non_dict_blob_degrades_to_all_null(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(user, workspace, settings='garbage')

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result, FRESH_SHAPE)

    def test_type_list_filters_unknown_and_dedupes(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(
            user,
            workspace,
            settings={'transactions': {'type': ['income', 'bogus', 'income', 'expense', 7]}},
        )

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result['transactions']['type'], ['income', 'expense'])


class TestHomeFacet(TestCase):
    """home layout facet: read normalization, the v1 -> v2 upgrade, PATCH semantics."""

    def test_normalize_blob_without_home_yields_null_facets(self):
        result = UserWorkspaceSettingsService._normalize_settings({'planned': {'status': 'done'}})
        self.assertEqual(result['home'], {'sections': None, 'charts': None, 'pinned_category_ids': None})

    def test_normalize_null_sections_stays_null(self):
        result = UserWorkspaceSettingsService._normalize_settings(
            {'home': {'sections': None, 'charts': {'budget': {'range': 6}}, 'pinned_category_ids': [3]}}
        )
        # Sub-facets degrade independently: the absent layout preference
        # stays null while the chart settings survive.
        self.assertIsNone(result['home']['sections'])
        self.assertEqual(
            result['home']['charts'],
            {
                'budget': {
                    'range': 6,
                    'currency': None,
                    'view': None,
                    'sort': None,
                    'metric': None,
                    'top_n': None,
                    'compare': None,
                    'scope': None,
                    'hidden_series': None,
                    'width': None,
                }
            },
        )
        self.assertEqual(result['home']['pinned_category_ids'], [3])

    def test_normalize_non_list_sections_degrades_to_null(self):
        result = UserWorkspaceSettingsService._normalize_settings({'home': {'sections': 'garbage'}})
        self.assertIsNone(result['home']['sections'])

    def test_normalize_stored_list_merges_missing_defaults_at_their_default_place(self):
        # The hand-worked merge rule: default order accounts, budget,
        # upcoming, recent, cashflow, balance-trend, category, pinned; the
        # stored list keeps recent (hidden) and budget; the missing
        # `accounts` has no stored predecessor so it goes to the front; the
        # missing `upcoming` goes after `budget`, its nearest stored
        # predecessor; the missing `cashflow` goes after `recent`, its
        # nearest stored predecessor - before budget, which the same pass
        # merged in later; the missing `balance-trend` goes after
        # `cashflow`, its nearest stored predecessor, hidden (catalog
        # widgets merge in off by default); the missing `category` goes
        # after `balance-trend`, its nearest stored predecessor, hidden for
        # the same reason; the missing `pinned` goes after `category`, its
        # nearest stored predecessor, hidden like the other catalog
        # widgets; a missing `visible` on a stored entry reads True.
        result = UserWorkspaceSettingsService._normalize_settings(
            {'home': {'sections': [{'key': 'recent', 'visible': False}, {'key': 'budget'}]}}
        )
        self.assertEqual(
            result['home']['sections'],
            [
                {'key': 'accounts', 'visible': True},
                {'key': 'recent', 'visible': False},
                {'key': 'cashflow', 'visible': True},
                {'key': 'balance-trend', 'visible': False},
                {'key': 'category', 'visible': False},
                {'key': 'pinned', 'visible': False},
                {'key': 'budget', 'visible': True},
                {'key': 'upcoming', 'visible': True},
            ],
        )

    def test_normalize_legacy_layout_appends_new_defaults_at_the_end(self):
        # A layout saved before a widget existed (every then-known key
        # present, any mix of visibility flags) merges the new defaults in
        # at the very end, each at its own merge visibility: `cashflow`
        # shipped visible, `balance-trend`, `category` and `pinned` are
        # off by default (a saved layout must not silently grow a widget).
        result = UserWorkspaceSettingsService._normalize_settings(
            {
                'home': {
                    'sections': [
                        {'key': 'accounts', 'visible': True},
                        {'key': 'budget', 'visible': False},
                        {'key': 'upcoming', 'visible': True},
                        {'key': 'recent', 'visible': False},
                    ]
                }
            }
        )
        self.assertEqual(
            result['home']['sections'],
            [
                {'key': 'accounts', 'visible': True},
                {'key': 'budget', 'visible': False},
                {'key': 'upcoming', 'visible': True},
                {'key': 'recent', 'visible': False},
                {'key': 'cashflow', 'visible': True},
                {'key': 'balance-trend', 'visible': False},
                {'key': 'category', 'visible': False},
                {'key': 'pinned', 'visible': False},
            ],
        )

    def test_normalize_off_by_default_key_merges_hidden_and_stored_entry_wins(self):
        # The balance trend ships off by default: a stored layout that
        # predates it merges the section hidden (the user's saved set is
        # unchanged until they switch it on), while an explicitly stored
        # balance-trend entry keeps the visibility the user chose.
        result = UserWorkspaceSettingsService._normalize_settings(
            {'home': {'sections': [{'key': 'accounts', 'visible': True}]}}
        )
        self.assertEqual(
            result['home']['sections'],
            [
                {'key': 'accounts', 'visible': True},
                {'key': 'budget', 'visible': True},
                {'key': 'upcoming', 'visible': True},
                {'key': 'recent', 'visible': True},
                {'key': 'cashflow', 'visible': True},
                {'key': 'balance-trend', 'visible': False},
                {'key': 'category', 'visible': False},
                {'key': 'pinned', 'visible': False},
            ],
        )
        result = UserWorkspaceSettingsService._normalize_settings(
            {
                'home': {
                    'sections': [
                        {'key': 'accounts', 'visible': True},
                        {'key': 'balance-trend', 'visible': True},
                    ]
                }
            }
        )
        # The explicitly stored entry keeps the visibility the user chose
        # (True, not the off-by-default merge value); the merged defaults
        # land ahead of it, after their own default-order predecessors -
        # except `category`, whose nearest default-order predecessor IS
        # the stored balance-trend, so it merges in last, still hidden;
        # `pinned` merges after it on the same rule.
        self.assertEqual(
            result['home']['sections'],
            [
                {'key': 'accounts', 'visible': True},
                {'key': 'budget', 'visible': True},
                {'key': 'upcoming', 'visible': True},
                {'key': 'recent', 'visible': True},
                {'key': 'cashflow', 'visible': True},
                {'key': 'balance-trend', 'visible': True},
                {'key': 'category', 'visible': False},
                {'key': 'pinned', 'visible': False},
            ],
        )

    def test_merge_visibility_map_covers_every_section_key(self):
        # The merge map and the schema Literal must grow together: a key
        # in one and not the other either 422s on write (missing from the
        # Literal) or silently merges visible (missing from the map).
        self.assertEqual(set(UserWorkspaceSettingsService._HOME_SECTION_DEFAULT_VISIBLE), set(get_args(HomeSectionKey)))

    def test_normalize_unknown_key_only_yields_null(self):
        # No known entry survives -> no ordering information -> no preference.
        # 'gauge' stays an unknown section key (never a widget); 'cashflow'
        # became a real one when the cash-flow widget landed.
        result = UserWorkspaceSettingsService._normalize_settings({'home': {'sections': [{'key': 'gauge'}]}})
        self.assertIsNone(result['home']['sections'])

    def test_normalize_duplicate_key_keeps_first_entry(self):
        result = UserWorkspaceSettingsService._normalize_settings(
            {'home': {'sections': [{'key': 'budget', 'visible': False}, {'key': 'budget', 'visible': True}]}}
        )
        self.assertEqual(
            result['home']['sections'],
            [
                {'key': 'accounts', 'visible': True},
                {'key': 'budget', 'visible': False},
                {'key': 'upcoming', 'visible': True},
                {'key': 'recent', 'visible': True},
                {'key': 'cashflow', 'visible': True},
                {'key': 'balance-trend', 'visible': False},
                {'key': 'category', 'visible': False},
                {'key': 'pinned', 'visible': False},
            ],
        )

    def test_get_on_v1_row_reads_default_layout_without_writeback(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        row = _make_row(user, workspace, settings={'planned': {'status': 'done'}}, version=1)

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result['version'], 4)
        self.assertIsNone(result['home']['sections'])
        self.assertIsNone(result['home']['charts'])
        self.assertIsNone(result['home']['pinned_category_ids'])
        row.refresh_from_db()
        self.assertEqual(row.version, 1)
        self.assertNotIn('home', row.settings)

    def test_update_stores_layout_and_bumps_version(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        row = _make_row(user, workspace, settings={}, version=1)
        sections = [{'key': key, 'visible': key != 'recent'} for key in ('accounts', 'budget', 'upcoming', 'recent')]

        result = UserWorkspaceSettingsService.update(
            user, workspace.id, UserWorkspaceSettingsUpdate(home={'sections': sections})
        )

        self.assertEqual(result['home']['sections'], sections)
        row.refresh_from_db()
        self.assertEqual(row.version, 4)
        self.assertEqual(
            row.settings['home'],
            {'sections': sections, 'charts': None, 'pinned_category_ids': None},
        )

    def test_patch_other_page_leaves_home_untouched(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        sections = [{'key': key, 'visible': True} for key in ('accounts', 'budget', 'upcoming', 'recent')]
        UserWorkspaceSettingsService.update(
            user, workspace.id, UserWorkspaceSettingsUpdate(home={'sections': sections})
        )

        UserWorkspaceSettingsService.update(user, workspace.id, UserWorkspaceSettingsUpdate(planned={'status': 'done'}))

        row = UserWorkspaceSettings.objects.for_workspace(workspace.id).get(user=user)
        # The planned patch never clobbers the saved layout. The stored
        # home IS re-normalized on every write (the merge rule), so the
        # previously stored list gains `cashflow` (visible) and
        # `balance-trend`, `category` and `pinned` (hidden, off by
        # default) - its saved order and visibility flags survive intact.
        self.assertEqual(
            row.settings['home'],
            {
                'sections': [
                    *sections,
                    {'key': 'cashflow', 'visible': True},
                    {'key': 'balance-trend', 'visible': False},
                    {'key': 'category', 'visible': False},
                    {'key': 'pinned', 'visible': False},
                ],
                'charts': None,
                'pinned_category_ids': None,
            },
        )

    def test_patch_empty_sections_stores_null(self):
        user = UserFactory()
        workspace = WorkspaceFactory()

        result = UserWorkspaceSettingsService.update(
            user, workspace.id, UserWorkspaceSettingsUpdate(home={'sections': []})
        )

        self.assertEqual(result['home'], {'sections': None, 'charts': None, 'pinned_category_ids': None})
        row = UserWorkspaceSettings.objects.for_workspace(workspace.id).get(user=user)
        self.assertEqual(row.settings['home'], {'sections': None, 'charts': None, 'pinned_category_ids': None})

    def test_update_schema_rejects_unknown_section_key(self):
        # The write-side Literal: an unknown key in a PATCH is a client bug
        # and must 422 - the read side degrades garbage, the write side
        # rejects it (the transactions.type split). 'gauge' stays an
        # unknown section key (never a widget); 'cashflow' became a real
        # one when the cash-flow widget landed.
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'sections': [{'key': 'gauge', 'visible': True}]})

    def test_update_schema_rejects_non_bool_visible(self):
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'sections': [{'key': 'recent', 'visible': 'maybe'}]})


class TestChartSettingsFacet(TestCase):
    """charts map + pinned categories: schema 422s, read normalization, round trip.

    'gauge' is the unknown-widget-key fixture throughout - never a key a
    later phase task may turn into a real widget (the cashflow precedent).
    """

    # The full 10-field chart entry the read side always produces (None
    # where nothing valid was stored) - the Out schema's full-shape,
    # never-partial rule.
    FULL_CHART_ENTRY = {
        'range': None,
        'currency': None,
        'view': None,
        'sort': None,
        'metric': None,
        'top_n': None,
        'compare': None,
        'scope': None,
        'hidden_series': None,
        'width': None,
    }

    def test_update_schema_rejects_unknown_widget_key_in_charts(self):
        # The write-side dict key Literal: an unknown widget key in a PATCH
        # is a client bug and must 422 - the read side degrades garbage,
        # the write side rejects it (the sections precedent).
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'charts': {'gauge': {'range': 6}}})

    def test_update_schema_rejects_unknown_chart_literals(self):
        # compare mirrors the reports pace endpoint's vocabulary
        # (previous | last_year | none), so 'next' is invalid there too;
        # scope is the balance-trend totals/accounts choice.
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'charts': {'budget': {'range': 4}}})
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'charts': {'budget': {'compare': 'next'}}})
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'charts': {'budget': {'view': 'grid'}}})
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'charts': {'balance-trend': {'scope': 'per-account'}}})

    def test_update_schema_ignores_unknown_fields_in_chart_entry(self):
        # Pydantic's extra='ignore': an unknown field can never persist
        # (the dump carries only known keys) - the same page-model
        # contract as the per-page update schemas.
        page = UserWorkspaceSettingsUpdate(home={'charts': {'budget': {'range': 6, 'frobnicate': 'x'}}})
        self.assertNotIn('frobnicate', page.home.model_dump()['charts']['budget'])

    def test_update_schema_dedupes_hidden_series_and_nulls_empty(self):
        page = UserWorkspaceSettingsUpdate(home={'charts': {'budget': {'hidden_series': ['a', 'b', 'a']}}})
        self.assertEqual(page.home.model_dump()['charts']['budget']['hidden_series'], ['a', 'b'])
        page = UserWorkspaceSettingsUpdate(home={'charts': {'budget': {'hidden_series': []}}})
        self.assertIsNone(page.home.model_dump()['charts']['budget']['hidden_series'])

    def test_update_schema_rejects_non_string_hidden_series_member(self):
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'charts': {'budget': {'hidden_series': ['a', 7]}}})

    def test_update_schema_rejects_unhashable_hidden_series_member(self):
        # Unhashable members return untouched from the before-validator so
        # the str item validation rejects them with 422, not 500 (the
        # transactions.type idiom).
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'charts': {'budget': {'hidden_series': [{'a': 1}]}}})

    def test_update_schema_rejects_fifth_pinned_category(self):
        # The done criterion: at most four pins. Every id is per-item
        # valid so only the collection cap can fire.
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'pinned_category_ids': [11, 12, 13, 14, 15]})

    def test_update_schema_rejects_non_positive_pinned_id(self):
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'pinned_category_ids': [3, 0]})
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'pinned_category_ids': [3, -2]})

    def test_update_schema_rejects_bool_pinned_id(self):
        # bool is an int subclass: a JSON true must not smuggle in as id 1
        # and silently pin an unrelated category.
        with self.assertRaises(PydanticValidationError):
            UserWorkspaceSettingsUpdate(home={'pinned_category_ids': [True, 2]})

    def test_update_schema_normalizes_empty_charts_and_pins_to_null(self):
        page = UserWorkspaceSettingsUpdate(home={'charts': {}, 'pinned_category_ids': []})
        dumped = page.home.model_dump()
        self.assertIsNone(dumped['charts'])
        self.assertIsNone(dumped['pinned_category_ids'])

    def test_normalize_charts_drops_unknown_keys_fields_and_values(self):
        result = UserWorkspaceSettingsService._normalize_settings(
            {
                'home': {
                    'charts': {
                        'budget': {'range': 6, 'bogus': 'x', 'view': 'desk', 'scope': 'lines'},
                        'balance-trend': {'scope': 'accounts'},
                        'gauge': {'range': 12},  # unknown widget key
                        'recent': 'garbage',  # non-dict entry
                    }
                }
            }
        )
        self.assertEqual(
            result['home']['charts'],
            {
                'budget': {**self.FULL_CHART_ENTRY, 'range': 6},
                'balance-trend': {**self.FULL_CHART_ENTRY, 'scope': 'accounts'},
            },
        )

    def test_normalize_charts_degrades_non_dict_map(self):
        result = UserWorkspaceSettingsService._normalize_settings({'home': {'charts': 'garbage'}})
        self.assertIsNone(result['home']['charts'])

    def test_normalize_charts_drops_entry_without_known_fields(self):
        # Nothing known to normalize: the entry is dropped and the map
        # degrades to no preference (all widgets keep their built-ins).
        result = UserWorkspaceSettingsService._normalize_settings({'home': {'charts': {'budget': {'frobnicate': 1}}}})
        self.assertIsNone(result['home']['charts'])

    def test_normalize_chart_currency_degrades_malformed_code(self):
        result = UserWorkspaceSettingsService._normalize_settings({'home': {'charts': {'budget': {'currency': 'pln'}}}})
        self.assertIsNone(result['home']['charts']['budget']['currency'])
        result = UserWorkspaceSettingsService._normalize_settings({'home': {'charts': {'budget': {'currency': 'PLN'}}}})
        self.assertEqual(result['home']['charts']['budget']['currency'], 'PLN')

    def test_normalize_chart_hidden_series_filters_dedupes_and_caps(self):
        result = UserWorkspaceSettingsService._normalize_settings(
            {'home': {'charts': {'budget': {'hidden_series': ['a', 7, 'b', 'a', {'x': 1}]}}}}
        )
        self.assertEqual(result['home']['charts']['budget']['hidden_series'], ['a', 'b'])

    def test_normalize_pinned_ids_filter_dedupe_and_cap(self):
        # 'x' wrong type, the second 7 a duplicate, 0/-2 not positive,
        # True a bool, and the surviving list capped at four.
        result = UserWorkspaceSettingsService._normalize_settings(
            {'home': {'pinned_category_ids': [7, 'x', 7, 0, -2, True, 3, 11, 5, 9]}}
        )
        self.assertEqual(result['home']['pinned_category_ids'], [7, 3, 11, 5])

    def test_normalize_pinned_ids_degrades_non_list_and_empty(self):
        result = UserWorkspaceSettingsService._normalize_settings({'home': {'pinned_category_ids': 'garbage'}})
        self.assertIsNone(result['home']['pinned_category_ids'])
        result = UserWorkspaceSettingsService._normalize_settings({'home': {'pinned_category_ids': []}})
        self.assertIsNone(result['home']['pinned_category_ids'])

    def test_update_stores_charts_and_pins_and_echoes_full_entry(self):
        user = UserFactory()
        workspace = WorkspaceFactory()

        result = UserWorkspaceSettingsService.update(
            user,
            workspace.id,
            UserWorkspaceSettingsUpdate(
                home={
                    'charts': {'budget': {'range': 6, 'compare': 'last_year'}, 'balance-trend': {'scope': 'accounts'}},
                    'pinned_category_ids': [3, 7],
                }
            ),
        )

        expected_entry = {**self.FULL_CHART_ENTRY, 'range': 6, 'compare': 'last_year'}
        expected_trend = {**self.FULL_CHART_ENTRY, 'scope': 'accounts'}
        self.assertEqual(result['home']['charts'], {'budget': expected_entry, 'balance-trend': expected_trend})
        self.assertEqual(result['home']['pinned_category_ids'], [3, 7])
        row = UserWorkspaceSettings.objects.for_workspace(workspace.id).get(user=user)
        self.assertEqual(row.settings['home']['charts'], {'budget': expected_entry, 'balance-trend': expected_trend})
        self.assertEqual(row.settings['home']['pinned_category_ids'], [3, 7])

    def test_get_on_v2_row_reads_default_chart_settings_without_writeback(self):
        # The done criterion: a blob written before this task reads with
        # default chart settings - the v2 -> v3 upgrade adds the null
        # facets in memory, and reads never write back.
        user = UserFactory()
        workspace = WorkspaceFactory()
        row = _make_row(user, workspace, settings={'home': {'sections': None}}, version=2)

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result['version'], 4)
        self.assertEqual(result['home'], {'sections': None, 'charts': None, 'pinned_category_ids': None})
        row.refresh_from_db()
        self.assertEqual(row.version, 2)
        self.assertEqual(row.settings['home'], {'sections': None})

    def test_patch_other_page_leaves_charts_untouched(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        UserWorkspaceSettingsService.update(
            user, workspace.id, UserWorkspaceSettingsUpdate(home={'charts': {'budget': {'range': 6}}})
        )

        UserWorkspaceSettingsService.update(user, workspace.id, UserWorkspaceSettingsUpdate(planned={'status': 'done'}))

        row = UserWorkspaceSettings.objects.for_workspace(workspace.id).get(user=user)
        self.assertEqual(row.settings['home']['charts'], {'budget': {**self.FULL_CHART_ENTRY, 'range': 6}})


class TestVersionUpgradePipeline(TestCase):
    """The v1 -> v2 -> v3 -> v4 pipeline: home facet added, chart facets
    added, calendar facet added, floor, clamp, write-back."""

    def test_upgrade_v1_walks_the_chain_to_current(self):
        blob = {'planned': {'status': 'done'}}
        upgraded, version = UserWorkspaceSettingsService._upgrade(blob, 1)
        self.assertEqual(
            upgraded,
            {
                'planned': {'status': 'done'},
                'home': {'sections': None, 'charts': None, 'pinned_category_ids': None},
                'calendar': {'view': None, 'layers': None},
            },
        )
        self.assertEqual(version, 4)

    def test_upgrade_v2_adds_chart_facets_and_reports_current(self):
        blob = {'planned': {'status': 'done'}, 'home': {'sections': [{'key': 'recent', 'visible': False}]}}
        upgraded, version = UserWorkspaceSettingsService._upgrade(blob, 2)
        self.assertEqual(
            upgraded,
            {
                'planned': {'status': 'done'},
                'home': {
                    'sections': [{'key': 'recent', 'visible': False}],
                    'charts': None,
                    'pinned_category_ids': None,
                },
                'calendar': {'view': None, 'layers': None},
            },
        )
        self.assertEqual(version, 4)

    def test_upgrade_v3_adds_the_calendar_facet_and_reports_current(self):
        # The done criterion: a blob written before the calendar facet
        # existed upgrades to the full v4 shape in memory - the saved
        # view reads as "no preference" (Month + default layers) without
        # disturbing any stored page.
        blob = {
            'planned': {'status': 'done'},
            'home': {'sections': None, 'charts': {'budget': {'range': 6}}, 'pinned_category_ids': [3]},
        }
        upgraded, version = UserWorkspaceSettingsService._upgrade(blob, 3)
        self.assertEqual(
            upgraded,
            {
                'planned': {'status': 'done'},
                'home': {'sections': None, 'charts': {'budget': {'range': 6}}, 'pinned_category_ids': [3]},
                'calendar': {'view': None, 'layers': None},
            },
        )
        self.assertEqual(version, 4)

    def test_upgrade_v4_blob_passes_through(self):
        blob = {
            'planned': {'status': 'done'},
            'home': {'sections': None, 'charts': {'budget': {'range': 6}}, 'pinned_category_ids': [3]},
            'calendar': {'view': 'week', 'layers': ['transactions']},
        }
        self.assertEqual(UserWorkspaceSettingsService._upgrade(blob, 4), (blob, 4))

    def test_upgrade_v0_floors_and_walks_the_chain(self):
        # A v0 row cannot exist (check constraint); the floor is exercised
        # as a direct unit call - the documented way to test the hook.
        blob = {'planned': {'status': 'done'}}
        upgraded, version = UserWorkspaceSettingsService._upgrade(blob, 0)
        self.assertEqual(
            upgraded,
            {
                'planned': {'status': 'done'},
                'home': {'sections': None, 'charts': None, 'pinned_category_ids': None},
                'calendar': {'view': None, 'layers': None},
            },
        )
        self.assertEqual(version, 4)

    def test_upgrade_future_version_clamps_report(self):
        blob = {'transfers': {'range': 'week'}}
        self.assertEqual(UserWorkspaceSettingsService._upgrade(blob, 99), (blob, 4))

    def test_get_on_newer_version_row_reports_current_without_writeback(self):
        user = UserFactory()
        workspace = WorkspaceFactory()
        row = _make_row(user, workspace, settings={'transfers': {'range': 'week'}}, version=5)

        result = UserWorkspaceSettingsService.get(user, workspace.id)

        self.assertEqual(result['version'], 4)
        self.assertEqual(result['transfers'], {'range': 'week'})
        row.refresh_from_db()
        self.assertEqual(row.version, 5)


class TestIsolation(TestCase):
    """user+workspace scoping: foreign rows invisible, never 403."""

    def test_other_user_gets_own_fresh_row(self):
        user_a = UserFactory()
        user_b = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(user_a, workspace, settings={'transfers': {'range': 'week'}})

        result_b = UserWorkspaceSettingsService.get(user_b, workspace.id)
        result_a = UserWorkspaceSettingsService.get(user_a, workspace.id)

        self.assertEqual(result_b, FRESH_SHAPE)
        self.assertEqual(result_a['transfers'], {'range': 'week'})
        self.assertEqual(UserWorkspaceSettings.objects.count(), 2)

    def test_other_user_update_never_touches_other_row(self):
        user_a = UserFactory()
        user_b = UserFactory()
        workspace = WorkspaceFactory()
        _make_row(user_a, workspace, settings={'transfers': {'range': 'week'}})

        UserWorkspaceSettingsService.update(
            user_b, workspace.id, UserWorkspaceSettingsUpdate(transfers={'range': 'year'})
        )

        row_a = UserWorkspaceSettings.objects.for_workspace(workspace.id).get(user=user_a)
        self.assertEqual(row_a.settings['transfers'], {'range': 'week'})

    def test_other_workspace_isolated(self):
        user = UserFactory()
        ws1 = WorkspaceFactory()
        ws2 = WorkspaceFactory()
        _make_row(user, ws1, settings={'transfers': {'range': 'week'}})

        UserWorkspaceSettingsService.update(user, ws2.id, UserWorkspaceSettingsUpdate(transfers={'range': 'year'}))

        self.assertEqual(UserWorkspaceSettings.objects.count(), 2)
        self.assertEqual(UserWorkspaceSettingsService.get(user, ws1.id)['transfers'], {'range': 'week'})
        self.assertEqual(UserWorkspaceSettingsService.get(user, ws2.id)['transfers'], {'range': 'year'})
