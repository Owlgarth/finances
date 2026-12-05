"""API tests for GET/PATCH /api/workspaces/member-settings (personal, no role gate)."""

from django.test import TestCase

from common.auth import create_access_token
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import UserWorkspaceSettings

# The pinned fresh shape (task 2 service contract, architect ruling
# 2026-10-27): every facet null = "no preference" (the page falls back
# to its built-in).
FRESH_SHAPE = {
    'version': 4,
    'planned': {'status': None, 'range': None, 'view': None, 'ordering': None},
    'transactions': {'range': None, 'type': None, 'ordering': None},
    'transfers': {'range': None},
    'calendar': {'view': None, 'layers': None},
    'home': {'sections': None, 'charts': None, 'pinned_category_ids': None},
}


class MemberSettingsAPITestCase(APIClientMixin, AuthMixin, TestCase):
    """Base: owner (self.user, via AuthMixin) + a member-role second user + a second workspace."""

    def setUp(self):
        APIClientMixin.setUp(self)
        AuthMixin.setUp(self)

        self.member_user = UserFactory(
            email='member@example.com',
            current_workspace=self.workspace,
        )
        WorkspaceMemberFactory(
            workspace=self.workspace,
            user=self.member_user,
            role='member',
        )

        self.other_workspace = WorkspaceFactory(name='Other Workspace')
        WorkspaceMemberFactory(
            workspace=self.other_workspace,
            user=self.user,
            role='admin',
        )

    def token_headers_for(self, user):
        """Bearer headers for a user other than self.user (AuthMixin mints only self.user's)."""
        return {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(user)}'}


class TestGetMemberSettings(MemberSettingsAPITestCase):
    """GET /member-settings: full fresh shape, get_or_create, idempotence, auth."""

    def test_get_without_auth_returns_401(self):
        self.get('/api/workspaces/member-settings')
        self.assertStatus(401)

    def test_get_returns_full_fresh_shape(self):
        data = self.get('/api/workspaces/member-settings', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data, FRESH_SHAPE)

    def test_get_creates_the_row(self):
        self.get('/api/workspaces/member-settings', **self.auth_headers())
        self.assertStatus(200)
        row = UserWorkspaceSettings.objects.for_workspace(self.workspace.id).get(user=self.user)
        self.assertEqual(row.version, 4)

    def test_get_carries_home_with_null_facets_on_fresh_row(self):
        data = self.get('/api/workspaces/member-settings', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['home'], {'sections': None, 'charts': None, 'pinned_category_ids': None})

    def test_get_twice_leaves_one_row(self):
        self.get('/api/workspaces/member-settings', **self.auth_headers())
        data = self.get('/api/workspaces/member-settings', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data, FRESH_SHAPE)
        self.assertEqual(UserWorkspaceSettings.objects.count(), 1)


class TestPatchMemberSettings(MemberSettingsAPITestCase):
    """PATCH /member-settings: page-level replace, absent pages untouched, 422s."""

    def test_patch_without_auth_returns_401(self):
        self.patch('/api/workspaces/member-settings', {'transfers': {'range': 'week'}})
        self.assertStatus(401)

    def test_patch_one_page_leaves_other_pages_untouched(self):
        data = self.patch(
            '/api/workspaces/member-settings',
            {'transfers': {'range': 'week'}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['transfers'], {'range': 'week'})
        self.assertEqual(data['planned'], FRESH_SHAPE['planned'])
        self.assertEqual(data['transactions'], FRESH_SHAPE['transactions'])

    def test_patch_page_replace_resets_omitted_facets_to_null(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'planned': {'status': 'done', 'range': 'year', 'view': 'recurring', 'ordering': 'name'}},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        data = self.patch(
            '/api/workspaces/member-settings',
            {'planned': {'status': 'pending'}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['planned'], {'status': 'pending', 'range': None, 'view': None, 'ordering': None})

    def test_patch_unknown_enum_literal_returns_422(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'planned': {'status': 'bogus'}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        # The 422 fires at body parsing - the service (and its get_or_create) never ran.
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_dedupes_type_list_in_response(self):
        data = self.patch(
            '/api/workspaces/member-settings',
            {'transactions': {'type': ['expense', 'income', 'expense']}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['transactions']['type'], ['expense', 'income'])

    def test_patch_empty_body_returns_full_shape(self):
        data = self.patch('/api/workspaces/member-settings', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data, FRESH_SHAPE)

    def test_patch_home_echoes_sections(self):
        sections = [
            {'key': 'recent', 'visible': False},
            {'key': 'accounts', 'visible': True},
            {'key': 'budget', 'visible': True},
            {'key': 'upcoming', 'visible': True},
        ]
        data = self.patch(
            '/api/workspaces/member-settings',
            {'home': {'sections': sections}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['home'], {'sections': sections, 'charts': None, 'pinned_category_ids': None})

    def test_patch_home_empty_sections_stores_null(self):
        data = self.patch(
            '/api/workspaces/member-settings',
            {'home': {'sections': []}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['home'], {'sections': None, 'charts': None, 'pinned_category_ids': None})

    def test_patch_home_unknown_section_key_returns_422(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'home': {'sections': [{'key': 'nope', 'visible': True}]}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        # The 422 fires at body parsing - the service (and its get_or_create) never ran.
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_home_non_bool_visible_returns_422(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'home': {'sections': [{'key': 'recent', 'visible': 'maybe'}]}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_charts_and_pins_echo_and_persist(self):
        payload = {
            'home': {
                'charts': {
                    'budget': {
                        'range': 6,
                        'compare': 'last_year',
                        'hidden_series': ['a', 'b', 'a'],
                    }
                },
                'pinned_category_ids': [3, 7],
            }
        }
        data = self.patch('/api/workspaces/member-settings', payload, **self.auth_headers())
        self.assertStatus(200)
        expected_entry = {
            'range': 6,
            'currency': None,
            'view': None,
            'sort': None,
            'metric': None,
            'top_n': None,
            'compare': 'last_year',
            'scope': None,
            'hidden_series': ['a', 'b'],
            'width': None,
        }
        self.assertEqual(data['home']['charts'], {'budget': expected_entry})
        self.assertEqual(data['home']['pinned_category_ids'], [3, 7])

        # A fresh GET re-normalizes the stored blob to the same shape.
        data = self.get('/api/workspaces/member-settings', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['home']['charts'], {'budget': expected_entry})
        self.assertEqual(data['home']['pinned_category_ids'], [3, 7])
        row = UserWorkspaceSettings.objects.for_workspace(self.workspace.id).get(user=self.user)
        self.assertEqual(row.settings['home']['charts'], {'budget': expected_entry})
        self.assertEqual(row.settings['home']['pinned_category_ids'], [3, 7])

    def test_patch_unknown_widget_key_in_charts_returns_422(self):
        # 'gauge' stays unknown on purpose - never a key a later phase
        # task may turn into a real widget.
        self.patch(
            '/api/workspaces/member-settings',
            {'home': {'charts': {'gauge': {'range': 6}}}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        # The 422 fires at body parsing - the service (and its get_or_create) never ran.
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_unknown_chart_literal_returns_422(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'home': {'charts': {'budget': {'range': 4}}}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_unknown_field_in_chart_entry_is_dropped(self):
        # Pydantic's extra='ignore': an unknown field can never persist.
        data = self.patch(
            '/api/workspaces/member-settings',
            {'home': {'charts': {'budget': {'range': 6, 'frobnicate': 'x'}}}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertNotIn('frobnicate', data['home']['charts']['budget'])

    def test_patch_fifth_pinned_category_returns_422(self):
        # The done criterion: a fifth pinned category is rejected with a
        # field error (max_length=4), straight from Pydantic, no DB hit.
        # Every id is per-item valid so only the collection cap can fire.
        self.patch(
            '/api/workspaces/member-settings',
            {'home': {'pinned_category_ids': [11, 12, 13, 14, 15]}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        self.assertIn('pinned_category_ids', str(self.response.json()))
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_non_positive_pinned_id_returns_422(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'home': {'pinned_category_ids': [3, -2]}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_empty_charts_and_pins_store_null(self):
        data = self.patch(
            '/api/workspaces/member-settings',
            {'home': {'charts': {}, 'pinned_category_ids': []}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['home'], {'sections': None, 'charts': None, 'pinned_category_ids': None})

    def test_patch_calendar_echoes_view_and_layers(self):
        data = self.patch(
            '/api/workspaces/member-settings',
            {'calendar': {'view': 'week', 'layers': ['transactions', 'forecast', 'transactions']}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['calendar'], {'view': 'week', 'layers': ['transactions', 'forecast']})

        # A fresh GET re-normalizes the stored blob to the same shape.
        data = self.get('/api/workspaces/member-settings', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['calendar'], {'view': 'week', 'layers': ['transactions', 'forecast']})
        row = UserWorkspaceSettings.objects.for_workspace(self.workspace.id).get(user=self.user)
        self.assertEqual(row.settings['calendar'], {'view': 'week', 'layers': ['transactions', 'forecast']})

    def test_patch_calendar_empty_layers_stores_null(self):
        data = self.patch(
            '/api/workspaces/member-settings',
            {'calendar': {'view': 'day', 'layers': []}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['calendar'], {'view': 'day', 'layers': None})

    def test_patch_calendar_unknown_view_returns_422(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'calendar': {'view': 'fortnight'}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        # The 422 fires at body parsing - the service (and its get_or_create) never ran.
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_calendar_unknown_layer_returns_422(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'calendar': {'layers': ['transactions', 'recurring']}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_calendar_non_string_layer_returns_422(self):
        # Unhashable/wrong-typed members pass the dedupe validator
        # untouched so the item Literal rejects them with 422, not 500
        # (the transactions.type idiom).
        self.patch(
            '/api/workspaces/member-settings',
            {'calendar': {'layers': ['transactions', 7]}},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        self.assertEqual(UserWorkspaceSettings.objects.count(), 0)

    def test_patch_calendar_unknown_field_is_dropped(self):
        # Pydantic's extra='ignore': an unknown field can never persist.
        data = self.patch(
            '/api/workspaces/member-settings',
            {'calendar': {'view': 'month', 'frobnicate': 'x'}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['calendar'], {'view': 'month', 'layers': None})

    def test_patch_other_page_leaves_calendar_untouched(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'calendar': {'view': 'week'}},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        data = self.patch(
            '/api/workspaces/member-settings',
            {'transfers': {'range': 'week'}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['calendar'], {'view': 'week', 'layers': None})


class TestMemberSettingsViewerRoleAPI(MemberSettingsAPITestCase):
    """Member settings are personal: a viewer GETs and PATCHes their own - no role gate."""

    user_role = 'viewer'

    def test_viewer_can_get_own_settings(self):
        data = self.get('/api/workspaces/member-settings', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data, FRESH_SHAPE)

    def test_viewer_can_patch_own_settings(self):
        data = self.patch(
            '/api/workspaces/member-settings',
            {'transfers': {'range': 'all'}},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['transfers'], {'range': 'all'})
        self.assertEqual(UserWorkspaceSettings.objects.count(), 1)


class TestMemberSettingsIsolationAPI(MemberSettingsAPITestCase):
    """Cross-user and cross-workspace isolation: foreign rows are unreachable by construction."""

    def test_second_member_has_independent_row(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'transfers': {'range': 'week'}},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        data_b = self.get('/api/workspaces/member-settings', **self.token_headers_for(self.member_user))
        self.assertStatus(200)
        self.assertEqual(data_b, FRESH_SHAPE)
        self.assertEqual(UserWorkspaceSettings.objects.count(), 2)

    def test_second_member_patch_never_touches_owner_row(self):
        self.patch(
            '/api/workspaces/member-settings',
            {'transfers': {'range': 'week'}},
            **self.auth_headers(),
        )

        self.patch(
            '/api/workspaces/member-settings',
            {'transfers': {'range': 'year'}},
            **self.token_headers_for(self.member_user),
        )
        self.assertStatus(200)

        row_a = UserWorkspaceSettings.objects.for_workspace(self.workspace.id).get(user=self.user)
        self.assertEqual(row_a.settings['transfers'], {'range': 'week'})

    def test_settings_do_not_leak_across_workspaces(self):
        # Workspace A (current): store a preference.
        self.patch(
            '/api/workspaces/member-settings',
            {'transfers': {'range': 'week'}},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        # Switch current workspace, then reuse the SAME token: WorkspaceJWTAuth
        # scopes off the user's DB current_workspace_id, so the identical
        # headers now operate on workspace B (the test_workspaces.py switch
        # mechanics). Workspace B must see a fresh row, not workspace A's.
        self.post(f'/api/workspaces/{self.other_workspace.id}/switch', {}, **self.auth_headers())
        self.assertStatus(200)

        data = self.get('/api/workspaces/member-settings', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['transfers'], {'range': None})
        self.assertEqual(data['planned'], FRESH_SHAPE['planned'])
        self.assertEqual(UserWorkspaceSettings.objects.count(), 2)

        # Workspace A's stored preference is untouched.
        row_a = UserWorkspaceSettings.objects.for_workspace(self.workspace.id).get(user=self.user)
        self.assertEqual(row_a.settings['transfers'], {'range': 'week'})
