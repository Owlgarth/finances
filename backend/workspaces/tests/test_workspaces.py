"""Tests for workspaces and workspace_members API endpoints."""

from datetime import date  # noqa: F401 (used by rewritten viewer tests)

from django.core import mail
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from accounts.factories import AccountFactory
from budgeting.factories import BudgetFactory as PlanBudgetFactory
from budgeting.services import PeriodService
from categories.factories import CategoryFactory
from common.auth import create_access_token
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.services import CurrencyCatalogService
from users.models import User
from workspaces.exceptions import WorkspaceNotFoundError
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import Workspace, WorkspaceInvitation, WorkspaceMember
from workspaces.services import WorkspaceService

# =============================================================================
# Base Test Class
# =============================================================================


class WorkspaceTestCase(APIClientMixin, AuthMixin, TestCase):
    """Base test case for workspace tests with authenticated user and data."""

    def setUp(self):
        """Set up test data for workspace API tests."""
        APIClientMixin.setUp(self)
        AuthMixin.setUp(self)

        self.admin_user = UserFactory(
            email='admin@example.com',
            current_workspace=self.workspace,
        )
        WorkspaceMemberFactory(
            workspace=self.workspace,
            user=self.admin_user,
            role='admin',
        )

        self.member_user = UserFactory(
            email='member@example.com',
            current_workspace=self.workspace,
        )
        WorkspaceMemberFactory(
            workspace=self.workspace,
            user=self.member_user,
            role='member',
        )

        self.viewer_user = UserFactory(
            email='viewer@example.com',
            current_workspace=self.workspace,
        )
        WorkspaceMemberFactory(
            workspace=self.workspace,
            user=self.viewer_user,
            role='viewer',
        )

        self.other_workspace = WorkspaceFactory(name='Other Workspace')
        WorkspaceMemberFactory(
            workspace=self.other_workspace,
            user=self.user,
            role='admin',
        )

    def create_token_for_user(self, user):
        """Helper to create JWT token for a user."""
        return create_access_token(user)


# =============================================================================
# List Workspaces Tests
# =============================================================================


class TestListWorkspaces(WorkspaceTestCase):
    """Tests for GET /backend/workspaces."""

    def test_list_returns_all_user_workspaces(self):
        """Test listing all workspaces the user has access to."""
        data = self.get('/api/workspaces', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data), 2)  # User is member of 2 workspaces

    def test_list_includes_member_count_for_every_workspace(self):
        """Every list row carries member_count (setUp: 4 members here, 1 there)."""
        data = self.get('/api/workspaces', **self.auth_headers())
        self.assertStatus(200)
        counts = {ws['id']: ws['member_count'] for ws in data}
        self.assertEqual(
            counts,
            {
                self.workspace.id: 4,
                self.other_workspace.id: 1,
            },
        )

    def test_list_query_count_constant_in_workspace_count(self):
        """Member counts arrive in ONE grouped query, not one per workspace."""
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        with CaptureQueriesContext(connection) as few:
            self.get('/api/workspaces', **self.auth_headers())
        self.assertStatus(200)

        for idx in range(3):
            extra = WorkspaceFactory(name=f'Extra Workspace {idx}')
            WorkspaceMemberFactory(workspace=extra, user=self.user, role='member')
        with CaptureQueriesContext(connection) as many:
            self.get('/api/workspaces', **self.auth_headers())
        self.assertStatus(200)

        # Floor guard: auth + membership list + the one member-count GROUP BY.
        # The two-run comparison pins the invariance - not an absolute number,
        # which auth and middleware queries would break on unrelated refactors.
        self.assertGreaterEqual(len(few.captured_queries), 3)
        self.assertEqual(len(few.captured_queries), len(many.captured_queries))

    def test_list_without_auth_returns_401(self):
        """Test that listing workspaces without authentication fails."""
        self.get('/api/workspaces')
        self.assertStatus(401)


# =============================================================================
# Get Current Workspace Tests
# =============================================================================


class TestGetCurrentWorkspace(WorkspaceTestCase):
    """Tests for GET /backend/workspaces/current."""

    def test_get_current_workspace_success(self):
        """Test getting current workspace details."""
        data = self.get('/api/workspaces/current', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['id'], self.workspace.id)
        self.assertEqual(data['name'], self.workspace_name)

    def test_get_current_workspace_includes_user_role(self):
        """GET /current should include user_role in the response."""
        data = self.get('/api/workspaces/current', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['user_role'], 'owner')

    def test_get_current_workspace_includes_member_count(self):
        """GET /current carries the workspace's member count (setUp: 4 members)."""
        data = self.get('/api/workspaces/current', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['member_count'], 4)

    def test_get_current_workspace_without_auth_fails(self):
        """Test that getting current workspace without authentication fails."""
        self.get('/api/workspaces/current')
        self.assertStatus(401)

    def test_get_current_workspace_returns_403_when_not_a_member(self):
        """A user with current_workspace_id set but no membership should get 403."""
        user = UserFactory(current_workspace=self.workspace)
        token = create_access_token(user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.get('/api/workspaces/current', **headers)
        self.assertStatus(403)


# =============================================================================
# Current Workspace Summary Tests
# =============================================================================


class TestGetCurrentWorkspaceSummary(WorkspaceTestCase):
    """Tests for GET /api/workspaces/current/summary."""

    def test_summary_returns_counts(self):
        """The three counts return in one request; archived/inactive excluded.

        setUp seeds 4 members of self.workspace (owner, admin, member,
        viewer); accounts/budgets are created here - 2 of each stay active.
        """
        AccountFactory(workspace=self.workspace)
        AccountFactory(workspace=self.workspace)
        AccountFactory(workspace=self.workspace, is_archived=True)
        PlanBudgetFactory(workspace=self.workspace)
        PlanBudgetFactory(workspace=self.workspace)
        PlanBudgetFactory(workspace=self.workspace, is_active=False)

        data = self.get('/api/workspaces/current/summary', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['member_count'], 4)
        self.assertEqual(data['account_count'], 2)
        self.assertEqual(data['budget_count'], 2)

    def test_summary_without_auth_fails(self):
        """Summary requires authentication."""
        self.get('/api/workspaces/current/summary')
        self.assertStatus(401)

    def test_summary_returns_403_when_not_a_member(self):
        """A user with current_workspace_id set but no membership gets 403."""
        user = UserFactory(current_workspace=self.workspace)
        token = create_access_token(user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.get('/api/workspaces/current/summary', **headers)
        self.assertStatus(403)

    def test_summary_service_raises_404_without_membership(self):
        """Defense-in-depth: a direct service call without membership 404s.

        The API layer never reaches this branch (WorkspaceJWTAuth rejects
        first); the check mirrors get_current's for callers that bypass it.
        """
        user = UserFactory(current_workspace=self.workspace)
        with self.assertRaises(WorkspaceNotFoundError):
            WorkspaceService.get_current_summary(user)


# =============================================================================
# Update Current Workspace Tests
# =============================================================================


class TestUpdateCurrentWorkspace(WorkspaceTestCase):
    """Tests for PUT /backend/workspaces/current."""

    def test_update_workspace_as_owner_success(self):
        """Test updating workspace name as owner."""
        payload = {'name': 'Updated Workspace Name'}
        data = self.put('/api/workspaces/current', payload, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Updated Workspace Name')

    def test_update_workspace_as_admin_success(self):
        """Test updating workspace name as admin."""
        self.admin_user.current_workspace = self.workspace
        self.admin_user.save()

        token = self.create_token_for_user(self.admin_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        payload = {'name': 'Admin Updated Name'}
        data = self.put('/api/workspaces/current', payload, **headers)
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Admin Updated Name')

    def test_update_workspace_as_member_fails(self):
        """Test that member cannot update workspace."""
        self.member_user.current_workspace = self.workspace
        self.member_user.save()

        token = self.create_token_for_user(self.member_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        payload = {'name': 'Should Not Work'}
        self.put('/api/workspaces/current', payload, **headers)
        self.assertStatus(403)

    def test_update_workspace_response_includes_user_role(self):
        """PUT /current should include user_role in the response."""
        payload = {'name': 'Updated Name'}
        data = self.put('/api/workspaces/current', payload, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['user_role'], 'owner')

    def test_update_workspace_without_auth_fails(self):
        """Test that updating workspace without authentication fails."""
        payload = {'name': 'Should Not Work'}
        self.put('/api/workspaces/current', payload)
        self.assertStatus(401)

    def test_update_workspace_icon_and_color(self):
        """PUT /current accepts registry icon/color keys; the response and a
        following GET carry them."""
        payload = {'name': 'Styled Workspace', 'icon': 'wallet', 'color': 'blue'}
        data = self.put('/api/workspaces/current', payload, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['icon'], 'wallet')
        self.assertEqual(data['color'], 'blue')

        data = self.get('/api/workspaces/current', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['icon'], 'wallet')
        self.assertEqual(data['color'], 'blue')

    def test_update_workspace_omitted_appearance_keys_keep_values(self):
        """Omitting icon/color on PUT /current leaves the stored keys
        intact while name still updates."""
        self.workspace.icon = 'wallet'
        self.workspace.color = 'blue'
        self.workspace.save()

        data = self.put('/api/workspaces/current', {'name': 'Renamed Only'}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Renamed Only')
        self.assertEqual(data['icon'], 'wallet')
        self.assertEqual(data['color'], 'blue')

    def test_update_workspace_explicit_null_clears_icon_and_color(self):
        """An explicit null icon/color on PUT /current clears them back to
        none; the response and a following GET carry the cleared keys."""
        self.workspace.icon = 'wallet'
        self.workspace.color = 'blue'
        self.workspace.save()

        data = self.put('/api/workspaces/current', {'icon': None, 'color': None}, **self.auth_headers())
        self.assertStatus(200)
        self.assertIsNone(data['icon'])
        self.assertIsNone(data['color'])

        data = self.get('/api/workspaces/current', **self.auth_headers())
        self.assertStatus(200)
        self.assertIsNone(data['icon'])
        self.assertIsNone(data['color'])

    def test_update_workspace_non_member_appearance_keys_return_422(self):
        """A non-registry icon key and a hex color are rejected by the schema
        (the 422 detail names the field)."""
        payload = {'icon': 'rocket', 'color': '#FF5733'}
        self.put('/api/workspaces/current', payload, **self.auth_headers())
        self.assertStatus(422)


# =============================================================================
# Switch Workspace Tests
# =============================================================================


class TestSwitchWorkspace(WorkspaceTestCase):
    """Tests for POST /backend/workspaces/{workspace_id}/switch."""

    def test_switch_workspace_success(self):
        """Test switching to another workspace."""
        data = self.post(f'/api/workspaces/{self.other_workspace.id}/switch', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertIn('message', data)

        # Verify user's current workspace was updated
        self.user.refresh_from_db()
        self.assertEqual(self.user.current_workspace_id, self.other_workspace.id)

    def test_switch_to_workspace_without_access_fails(self):
        """Test that switching to workspace without access fails."""
        # Create a workspace the user is not a member of
        forbidden_workspace = WorkspaceFactory(name='Forbidden Workspace')

        self.post(f'/api/workspaces/{forbidden_workspace.id}/switch', {}, **self.auth_headers())
        self.assertStatus(404)

    def test_switch_workspace_without_auth_fails(self):
        """Test that switching workspace without authentication fails."""
        self.post(f'/api/workspaces/{self.other_workspace.id}/switch', {})
        self.assertStatus(401)


# =============================================================================
# Set Default Budget Tests
# =============================================================================


class TestSetDefaultBudget(WorkspaceTestCase):
    """Tests for PUT /api/workspaces/{workspace_id}/default-budget."""

    def setUp(self):
        super().setUp()
        self.budget = PlanBudgetFactory(workspace=self.workspace, name='Household')

    def test_set_default_budget_as_owner(self):
        payload = {'budget_id': self.budget.id}
        data = self.put(f'/api/workspaces/{self.workspace.id}/default-budget', payload, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['default_budget_id'], self.budget.id)

        self.workspace.refresh_from_db()
        self.assertEqual(self.workspace.default_budget_id, self.budget.id)

    def test_clear_default_budget(self):
        self.workspace.default_budget = self.budget
        self.workspace.save(update_fields=['default_budget'])

        data = self.put(
            f'/api/workspaces/{self.workspace.id}/default-budget', {'budget_id': None}, **self.auth_headers()
        )
        self.assertStatus(200)
        self.assertIsNone(data['default_budget_id'])

        self.workspace.refresh_from_db()
        self.assertIsNone(self.workspace.default_budget_id)

    def test_set_default_budget_works_for_non_current_workspace(self):
        """Explicit workspace id - must work right after a legacy import creates other workspaces."""
        other_budget = PlanBudgetFactory(workspace=self.other_workspace, name='Other budget')
        payload = {'budget_id': other_budget.id}
        data = self.put(f'/api/workspaces/{self.other_workspace.id}/default-budget', payload, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['default_budget_id'], other_budget.id)

    def test_budget_from_another_workspace_rejected(self):
        foreign_budget = PlanBudgetFactory(workspace=self.other_workspace)
        payload = {'budget_id': foreign_budget.id}
        self.put(f'/api/workspaces/{self.workspace.id}/default-budget', payload, **self.auth_headers())
        self.assertStatus(400)

    def test_archived_budget_rejected(self):
        archived = PlanBudgetFactory(workspace=self.workspace, is_active=False)
        self.put(
            f'/api/workspaces/{self.workspace.id}/default-budget', {'budget_id': archived.id}, **self.auth_headers()
        )
        self.assertStatus(400)

    def test_member_cannot_set_default_budget(self):
        token = self.create_token_for_user(self.member_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}
        self.put(f'/api/workspaces/{self.workspace.id}/default-budget', {'budget_id': self.budget.id}, **headers)
        self.assertStatus(403)

    def test_non_member_workspace_returns_404(self):
        forbidden = WorkspaceFactory(name='Forbidden')
        forbidden_budget = PlanBudgetFactory(workspace=forbidden)
        self.put(
            f'/api/workspaces/{forbidden.id}/default-budget', {'budget_id': forbidden_budget.id}, **self.auth_headers()
        )
        self.assertStatus(404)

    def test_requires_auth(self):
        self.put(f'/api/workspaces/{self.workspace.id}/default-budget', {'budget_id': self.budget.id})
        self.assertStatus(401)


class TestSetDefaultBudgetLockOrder(TestCase):
    """set_default_budget locks the BUDGET row before validating it and
    before its workspace pointer write. The archive path
    (BudgetService.set_archive_status) holds the same budget-row lock from
    its write until commit and then clears the pointer conditionally, so
    the two transactions serialize: either the pointer write commits first
    and the conditional clear removes it, or the locked read already sees
    is_active=False and rejects - the pointer can never survive on an
    archived budget. Both paths take the budget lock before the workspace
    row, one uniform order."""

    def setUp(self):
        self.workspace = WorkspaceFactory(name='Lock Order')
        self.budget = PlanBudgetFactory(workspace=self.workspace, name='Household')

    def test_set_default_budget_reads_budget_under_lock_before_the_pointer_write(self):
        with CaptureQueriesContext(connection) as ctx:
            WorkspaceService.set_default_budget(self.workspace.id, self.budget.id, 'owner')

        queries = [q['sql'] for q in ctx.captured_queries]
        first_workspace_read = next(sql for sql in queries if '"workspaces"' in sql)
        budget_locks = [i for i, sql in enumerate(queries) if '"budgets"' in sql and 'FOR UPDATE' in sql]
        workspace_locks = [i for i, sql in enumerate(queries) if '"workspaces"' in sql and 'FOR UPDATE' in sql]
        pointer_writes = [i for i, sql in enumerate(queries) if sql.startswith('UPDATE "workspaces"')]

        # The workspace is pre-read unlocked (negative control); the first
        # and only budget read carries FOR UPDATE with the active filter
        # inside the locked statement; nothing else locks either row.
        self.assertNotIn('FOR UPDATE', first_workspace_read)
        self.assertEqual(len(budget_locks), 1)
        self.assertIn('is_active', queries[budget_locks[0]])
        self.assertEqual(workspace_locks, [])
        # The lock precedes the pointer write - the race-closing order.
        self.assertEqual(len(pointer_writes), 1)
        self.assertLess(budget_locks[0], pointer_writes[0])


# =============================================================================
# List Workspace Members Tests
# =============================================================================


class TestListWorkspaceMembers(WorkspaceTestCase):
    """Tests for GET /backend/workspaces/{workspace_id}/members."""

    def test_list_members_success(self):
        """Test listing all members in workspace."""
        data = self.get(f'/api/workspaces/{self.workspace.id}/members', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data), 4)  # owner, admin, member, viewer

    def test_list_members_ordered_by_role(self):
        """Test that members are ordered by role (alphabetically, then email)."""
        data = self.get(f'/api/workspaces/{self.workspace.id}/members', **self.auth_headers())
        self.assertStatus(200)
        # Ordering is alphabetical descending on role name (viewer > owner > member > admin)
        roles = [m['role'] for m in data]
        # Should be in descending alphabetical order
        self.assertEqual(roles, sorted(roles, reverse=True))

    def test_list_members_without_access_fails(self):
        """Test that listing members without workspace access fails."""
        # Create a user who is not a member of the workspace
        non_member = UserFactory(current_workspace=None)
        token = self.create_token_for_user(non_member)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.get(f'/api/workspaces/{self.workspace.id}/members', **headers)
        self.assertStatus(404)

    def test_list_members_without_auth_fails(self):
        """Test that listing members without authentication fails."""
        self.get(f'/api/workspaces/{self.workspace.id}/members')
        self.assertStatus(401)


# =============================================================================
# Add Member to Workspace Tests
# =============================================================================


class TestAddMemberToWorkspace(WorkspaceTestCase):
    """Tests for POST /api/workspaces/{workspace_id}/members/add (invite flow)."""

    def test_unknown_address_creates_invitation(self):
        """Unknown address: no account, no member row - an invitation is created."""
        initial_member_count = WorkspaceMember.objects.filter(workspace_id=self.workspace.id).count()

        payload = {'email': 'newuser@example.com', 'role': 'member'}
        data = self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload, **self.auth_headers())

        self.assertStatus(201)
        # Locale-independent: one response shape, no existing-vs-new signal
        self.assertEqual(set(data), {'message'})

        self.assertFalse(User.objects.filter(email='newuser@example.com').exists())
        self.assertEqual(
            WorkspaceMember.objects.filter(workspace_id=self.workspace.id).count(),
            initial_member_count,
        )
        invitation = WorkspaceInvitation.objects.filter(email='newuser@example.com').first()
        self.assertIsNotNone(invitation)
        self.assertEqual(invitation.workspace_id, self.workspace.id)
        self.assertEqual(invitation.role, 'member')
        self.assertIsNone(invitation.accepted_at)
        self.assertIsNone(invitation.revoked_at)

    def test_add_existing_user_as_member(self):
        """Test adding an existing user to workspace."""
        UserFactory(email='existing@example.com')

        initial_member_count = WorkspaceMember.objects.filter(workspace_id=self.workspace.id).count()

        payload = {'email': 'existing@example.com', 'role': 'viewer'}
        data = self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload, **self.auth_headers())

        self.assertStatus(201)
        self.assertEqual(set(data), {'message'})

        self.assertEqual(
            WorkspaceMember.objects.filter(workspace_id=self.workspace.id).count(),
            initial_member_count + 1,
        )

    def test_add_member_response_identical_for_existing_and_new_user(self):
        """The add response must not leak whether the email was already registered."""
        UserFactory(email='parity_existing@example.com')

        existing_data = self.post(
            f'/api/workspaces/{self.workspace.id}/members/add',
            {'email': 'parity_existing@example.com', 'role': 'viewer'},
            **self.auth_headers(),
        )
        self.assertStatus(201)

        new_data = self.post(
            f'/api/workspaces/{self.workspace.id}/members/add',
            {'email': 'parity_new@example.com', 'role': 'viewer'},
            **self.auth_headers(),
        )
        self.assertStatus(201)

        # Locale-independent: identical key set, and the SAME message template -
        # the only difference is the address the admin typed (no branch signal)
        self.assertEqual(set(existing_data), {'message'})
        self.assertEqual(set(new_data), {'message'})
        self.assertEqual(
            existing_data['message'].replace('parity_existing@example.com', 'X'),
            new_data['message'].replace('parity_new@example.com', 'X'),
        )

    def test_add_already_member_fails(self):
        """Test that adding a user who is already a member fails."""
        payload = {'email': 'admin@example.com', 'role': 'member'}
        self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(len(mail.outbox), 0)

    def test_add_member_as_admin_succeeds(self):
        """Test that admin can invite members."""
        self.admin_user.current_workspace = self.workspace
        self.admin_user.save()

        token = self.create_token_for_user(self.admin_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        payload = {'email': 'byadmin@example.com', 'role': 'member'}
        self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload, **headers)
        self.assertStatus(201)

    def test_add_member_as_member_fails(self):
        """Test that regular member cannot invite new members."""
        self.member_user.current_workspace = self.workspace
        self.member_user.save()

        token = self.create_token_for_user(self.member_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        payload = {'email': 'shouldfail@example.com', 'role': 'viewer'}
        self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload, **headers)
        self.assertStatus(403)

    def test_add_existing_user_minimal_payload_succeeds(self):
        """Existing user can be added with email + role only."""
        UserFactory(email='nopwd@example.com')
        payload = {'email': 'nopwd@example.com', 'role': 'viewer'}
        data = self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(set(data), {'message'})

    def test_add_existing_user_does_not_change_their_current_workspace(self):
        """Adding an existing user to a workspace does not change their current_workspace."""
        existing = UserFactory(email='e@example.com')
        original_ws = WorkspaceFactory(name='Original')
        existing.current_workspace = original_ws
        existing.save()

        payload = {'email': 'e@example.com', 'role': 'viewer'}
        self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload, **self.auth_headers())
        self.assertStatus(201)

        existing.refresh_from_db()
        self.assertEqual(existing.current_workspace, original_ws)

    def test_unknown_address_gets_invitation_email_not_set_password_link(self):
        """Unknown address: one invitation email with an /invite accept link -
        no account creation, no /reset-password set-password link."""
        payload = {'email': 'brand_new@example.com', 'role': 'member'}
        self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload, **self.auth_headers())

        self.assertStatus(201)
        self.assertFalse(User.objects.filter(email='brand_new@example.com').exists())

        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ['brand_new@example.com'])
        self.assertIn('/invite?token=', mail.outbox[0].body)
        self.assertNotIn('/reset-password', mail.outbox[0].body)

    def test_add_member_without_auth_fails(self):
        """Test that adding member without authentication fails."""
        payload = {'email': 'test@example.com', 'role': 'viewer'}
        self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload)
        self.assertStatus(401)

    def test_add_ignores_password_key_for_unknown_address(self):
        """The dropped wire key is silently ignored (Pydantic extra=ignore): a
        stale client sending `password` still just creates an invitation."""
        payload = {'email': 'stale_client@example.com', 'password': 'abc', 'role': 'member'}
        self.post(f'/api/workspaces/{self.workspace.id}/members/add', payload, **self.auth_headers())

        self.assertStatus(201)
        self.assertFalse(User.objects.filter(email='stale_client@example.com').exists())
        self.assertTrue(WorkspaceInvitation.objects.filter(email='stale_client@example.com').exists())


# =============================================================================
# Update Member Role Tests
# =============================================================================


class TestUpdateMemberRole(WorkspaceTestCase):
    """Tests for PUT /backend/workspaces/{workspace_id}/members/{member_user_id}/role."""

    def test_update_role_as_owner_success(self):
        """Test updating member role as owner."""
        payload = {'role': 'viewer'}
        data = self.put(
            f'/api/workspaces/{self.workspace.id}/members/{self.member_user.id}/role', payload, **self.auth_headers()
        )
        self.assertStatus(200)
        self.assertEqual(data['new_role'], 'viewer')

    def test_update_own_role_fails(self):
        """Test that updating your own role fails."""
        payload = {'role': 'admin'}
        self.put(f'/api/workspaces/{self.workspace.id}/members/{self.user.id}/role', payload, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(len(mail.outbox), 0)

    def test_update_owner_role_fails(self):
        """Test that changing owner role fails."""
        payload = {'role': 'admin'}
        self.put(f'/api/workspaces/{self.workspace.id}/members/{self.user.id}/role', payload, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(len(mail.outbox), 0)

    def test_admin_cannot_update_other_admin(self):
        """Test that admin cannot update another admin's role."""
        # Promote member_user to admin
        member = WorkspaceMember.objects.get(
            workspace_id=self.workspace.id,
            user_id=self.member_user.id,
        )
        member.role = 'admin'
        member.save()

        self.admin_user.current_workspace = self.workspace
        self.admin_user.save()

        token = self.create_token_for_user(self.admin_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        payload = {'role': 'member'}
        self.put(f'/api/workspaces/{self.workspace.id}/members/{self.member_user.id}/role', payload, **headers)
        self.assertStatus(403)
        self.assertEqual(len(mail.outbox), 0)

    def test_update_role_as_member_fails(self):
        """Test that regular member cannot update roles."""
        self.member_user.current_workspace = self.workspace
        self.member_user.save()

        token = self.create_token_for_user(self.member_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        payload = {'role': 'viewer'}
        self.put(f'/api/workspaces/{self.workspace.id}/members/{self.viewer_user.id}/role', payload, **headers)
        self.assertStatus(403)
        self.assertEqual(len(mail.outbox), 0)

    def test_update_role_nonexistent_member_returns_404(self):
        """A nonexistent member_user_id returns the documented 404, not a 500."""
        payload = {'role': 'viewer'}
        data = self.put(f'/api/workspaces/{self.workspace.id}/members/99999/role', payload, **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(data['detail'], 'Member not found in this workspace')
        self.assertEqual(data['code'], 'workspace_member_not_found')
        self.assertEqual(len(mail.outbox), 0)

    def test_update_role_nonexistent_workspace_returns_404(self):
        """A nonexistent workspace_id returns the documented 404, not a 500.

        validate_access (API layer) raises WorkspaceNotFoundError before the
        service runs; the service derives the same 404 from the locked member
        fetch for direct callers.
        """
        payload = {'role': 'viewer'}
        data = self.put(f'/api/workspaces/99999/members/{self.member_user.id}/role', payload, **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(data['detail'], 'Workspace not found')
        self.assertEqual(data['code'], 'workspace_not_found')
        self.assertEqual(len(mail.outbox), 0)


# =============================================================================
# Remove Member from Workspace Tests
# =============================================================================


class TestRemoveMemberFromWorkspace(WorkspaceTestCase):
    """Tests for DELETE /backend/workspaces/{workspace_id}/members/{member_user_id}."""

    def test_remove_member_as_owner_success(self):
        """Test removing a member as owner."""
        initial_count = WorkspaceMember.objects.filter(workspace_id=self.workspace.id).count()

        self.delete(f'/api/workspaces/{self.workspace.id}/members/{self.viewer_user.id}', **self.auth_headers())
        self.assertStatus(204)

        self.assertEqual(
            WorkspaceMember.objects.filter(workspace_id=self.workspace.id).count(),
            initial_count - 1,
        )

    def test_remove_member_clears_current_workspace(self):
        """Test that removing a member clears their current_workspace_id if it points to this workspace."""
        self.viewer_user.current_workspace = self.workspace
        self.viewer_user.save()

        self.delete(f'/api/workspaces/{self.workspace.id}/members/{self.viewer_user.id}', **self.auth_headers())
        self.assertStatus(204)

        self.viewer_user.refresh_from_db()
        self.assertIsNone(self.viewer_user.current_workspace_id)

    def test_remove_member_switches_to_other_workspace(self):
        """Test that removed member is switched to another workspace if available."""
        other_ws = WorkspaceFactory(name='Other WS')
        WorkspaceMemberFactory(workspace=other_ws, user=self.viewer_user, role='member')

        self.viewer_user.current_workspace = self.workspace
        self.viewer_user.save()

        self.delete(f'/api/workspaces/{self.workspace.id}/members/{self.viewer_user.id}', **self.auth_headers())
        self.assertStatus(204)

        self.viewer_user.refresh_from_db()
        self.assertEqual(self.viewer_user.current_workspace_id, other_ws.id)

    def test_remove_member_preserves_current_workspace_if_different(self):
        """Test that removing a member doesn't change their current_workspace if it points elsewhere."""
        other_ws = WorkspaceFactory(name='Other WS')
        WorkspaceMemberFactory(workspace=other_ws, user=self.viewer_user, role='member')

        self.viewer_user.current_workspace = other_ws
        self.viewer_user.save()

        self.delete(f'/api/workspaces/{self.workspace.id}/members/{self.viewer_user.id}', **self.auth_headers())
        self.assertStatus(204)

        self.viewer_user.refresh_from_db()
        self.assertEqual(self.viewer_user.current_workspace_id, other_ws.id)

    def test_remove_yourself_fails(self):
        """Test that removing yourself fails."""
        self.delete(f'/api/workspaces/{self.workspace.id}/members/{self.user.id}', **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(len(mail.outbox), 0)

    def test_remove_owner_fails(self):
        """Test that removing owner fails."""
        self.delete(f'/api/workspaces/{self.workspace.id}/members/{self.user.id}', **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(len(mail.outbox), 0)

    def test_admin_cannot_remove_other_admin(self):
        """Test that admin cannot remove another admin."""
        # Promote member_user to admin
        member = WorkspaceMember.objects.get(
            workspace_id=self.workspace.id,
            user_id=self.member_user.id,
        )
        member.role = 'admin'
        member.save()

        self.admin_user.current_workspace = self.workspace
        self.admin_user.save()

        token = self.create_token_for_user(self.admin_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.delete(f'/api/workspaces/{self.workspace.id}/members/{self.member_user.id}', **headers)
        self.assertStatus(403)
        self.assertEqual(len(mail.outbox), 0)

    def test_remove_member_as_member_fails(self):
        """Test that regular member cannot remove other members."""
        self.member_user.current_workspace = self.workspace
        self.member_user.save()

        token = self.create_token_for_user(self.member_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.delete(f'/api/workspaces/{self.workspace.id}/members/{self.viewer_user.id}', **headers)
        self.assertStatus(403)
        self.assertEqual(len(mail.outbox), 0)


# =============================================================================
# Leave Workspace Tests
# =============================================================================


class TestLeaveWorkspace(WorkspaceTestCase):
    """Tests for POST /backend/workspaces/{workspace_id}/members/leave."""

    def test_leave_workspace_as_member_success(self):
        """Test leaving workspace as member."""
        self.member_user.current_workspace = self.workspace
        self.member_user.save()

        token = self.create_token_for_user(self.member_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        initial_count = WorkspaceMember.objects.filter(workspace_id=self.workspace.id).count()

        self.post(f'/api/workspaces/{self.workspace.id}/members/leave', {}, **headers)
        self.assertStatus(200)

        self.assertEqual(
            WorkspaceMember.objects.filter(workspace_id=self.workspace.id).count(),
            initial_count - 1,
        )

        self.member_user.refresh_from_db()
        self.assertIsNone(self.member_user.current_workspace_id)

    def test_leave_only_workspace_as_member_sets_current_workspace_to_none(self):
        """Member can leave their only workspace; current_workspace becomes None."""
        self.member_user.current_workspace = self.workspace
        self.member_user.save()

        token = self.create_token_for_user(self.member_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.post(f'/api/workspaces/{self.workspace.id}/members/leave', {}, **headers)
        self.assertStatus(200)

        self.member_user.refresh_from_db()
        self.assertIsNone(self.member_user.current_workspace_id)

    def test_leave_workspace_as_owner_fails(self):
        """Test that owner cannot leave workspace."""
        self.post(f'/api/workspaces/{self.workspace.id}/members/leave', {}, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(len(mail.outbox), 0)

    def test_leave_workspace_without_auth_fails(self):
        """Test that leaving workspace without authentication fails."""
        self.post(f'/api/workspaces/{self.workspace.id}/members/leave', {})
        self.assertStatus(401)
        self.assertEqual(len(mail.outbox), 0)


# =============================================================================
# Reset Member Password Tests
# =============================================================================


class TestResetMemberPassword(WorkspaceTestCase):
    """Tests for PUT /backend/workspaces/{workspace_id}/members/{user_id}/reset-password.

    The endpoint sends the member a reset link instead of accepting a
    new password; the member sets their own password through the link.
    """

    def test_reset_password_as_owner_success(self):
        """Resetting member password as owner emails the link and changes nothing."""
        self.member_user.set_password('memberpass123')
        self.member_user.save()

        data = self.put(
            f'/api/workspaces/{self.workspace.id}/members/{self.member_user.id}/reset-password',
            {},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertIn('message', data)

        # The password is untouched - the member sets their own via the emailed link
        self.member_user.refresh_from_db()
        self.assertTrue(self.member_user.check_password('memberpass123'))
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, [self.member_user.email])
        self.assertIn('administrator', mail.outbox[0].body)

    def test_reset_own_password_fails(self):
        """Test that resetting your own password fails."""
        self.put(
            f'/api/workspaces/{self.workspace.id}/members/{self.user.id}/reset-password', {}, **self.auth_headers()
        )
        self.assertStatus(400)
        self.assertEqual(len(mail.outbox), 0)

    def test_reset_owner_password_fails(self):
        """Test that triggering the link for the owner fails (admin targets owner)."""
        self.admin_user.current_workspace = self.workspace
        self.admin_user.save()

        token = self.create_token_for_user(self.admin_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.put(f'/api/workspaces/{self.workspace.id}/members/{self.user.id}/reset-password', {}, **headers)
        self.assertStatus(400)
        self.assertEqual(len(mail.outbox), 0)

    def test_admin_cannot_reset_other_admin_password(self):
        """Test that admin cannot reset another admin's password."""
        # Make the target user an admin
        member = WorkspaceMember.objects.get(
            workspace_id=self.workspace.id,
            user_id=self.member_user.id,
        )
        member.role = 'admin'
        member.save()

        self.admin_user.current_workspace = self.workspace
        self.admin_user.save()

        token = self.create_token_for_user(self.admin_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.put(f'/api/workspaces/{self.workspace.id}/members/{self.member_user.id}/reset-password', {}, **headers)
        self.assertStatus(403)
        self.assertEqual(len(mail.outbox), 0)

    def test_reset_password_as_member_fails(self):
        """Test that regular member cannot reset passwords."""
        self.member_user.current_workspace = self.workspace
        self.member_user.save()

        token = self.create_token_for_user(self.member_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.put(f'/api/workspaces/{self.workspace.id}/members/{self.viewer_user.id}/reset-password', {}, **headers)
        self.assertStatus(403)
        self.assertEqual(len(mail.outbox), 0)


# =============================================================================
# Create Workspace Tests
# =============================================================================


class TestCreateWorkspace(APIClientMixin, TestCase):
    """Tests for POST /api/workspaces."""

    def setUp(self):
        """Set up test data."""
        APIClientMixin.setUp(self)
        self.user = UserFactory()
        self.auth_token = create_access_token(self.user)

    def auth_headers(self):
        """Get auth headers for authenticated requests."""
        return {'HTTP_AUTHORIZATION': f'Bearer {self.auth_token}'}

    def test_create_workspace_returns_201(self):
        """Test that creating workspace returns 201 with WorkspaceOut."""
        payload = {'name': 'New Workspace'}
        data = self.post('/api/workspaces', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['name'], 'New Workspace')
        self.assertEqual(data['user_role'], 'owner')
        self.assertIn('id', data)

    def test_create_workspace_sets_current_workspace(self):
        """Test that creating workspace sets user.current_workspace."""
        payload = {'name': 'New Workspace'}
        self.post('/api/workspaces', payload, **self.auth_headers())
        self.assertStatus(201)

        self.user.refresh_from_db()
        self.assertEqual(self.user.current_workspace.name, 'New Workspace')

    def test_create_workspace_with_switch_to_false_keeps_current_workspace(self):
        """switch_to: false creates the workspace but keeps the current one.

        Everything else about the create is unchanged: the 201 response still
        describes the NEW workspace with the owner role.
        """
        first = WorkspaceFactory(name='First Workspace')
        self.user.current_workspace = first
        self.user.save(update_fields=['current_workspace'])

        payload = {'name': 'New Workspace', 'switch_to': False}
        data = self.post('/api/workspaces', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['name'], 'New Workspace')
        self.assertEqual(data['user_role'], 'owner')
        self.assertNotEqual(data['id'], first.id)

        self.user.refresh_from_db()
        self.assertEqual(self.user.current_workspace_id, first.id)

    def test_create_workspace_without_auth_fails(self):
        """Test that creating workspace without authentication fails."""
        payload = {'name': 'New Workspace'}
        self.post('/api/workspaces', payload)
        self.assertStatus(401)

    def test_create_workspace_with_blank_name_fails(self):
        """Test that creating a workspace with blank name returns 422."""
        payload = {'name': '   '}
        self.post('/api/workspaces', payload, **self.auth_headers())
        self.assertStatus(422)

    def test_create_workspace_with_empty_name_fails(self):
        """Test that creating a workspace with empty name returns 422."""
        payload = {'name': ''}
        self.post('/api/workspaces', payload, **self.auth_headers())
        self.assertStatus(422)

    def test_create_workspace_with_icon_and_color(self):
        """POST /api/workspaces accepts registry icon/color keys; the 201
        response carries them."""
        payload = {'name': 'Styled Workspace', 'icon': 'home', 'color': 'violet'}
        data = self.post('/api/workspaces', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['icon'], 'home')
        self.assertEqual(data['color'], 'violet')


# =============================================================================
# Delete Workspace Tests
# =============================================================================


class TestDeleteWorkspace(APIClientMixin, AuthMixin, TestCase):
    """Tests for DELETE /api/workspaces/{workspace_id}."""

    def setUp(self):
        """Set up test data."""
        APIClientMixin.setUp(self)
        AuthMixin.setUp(self)

        self.second_workspace = WorkspaceService.create_workspace(
            user=self.user, name='Second Workspace', create_demo=False
        )

    def test_delete_workspace_returns_204(self):
        """Test that deleting workspace returns 204."""
        ws_id = self.second_workspace.id
        self.delete(f'/api/workspaces/{ws_id}', **self.auth_headers())
        self.assertStatus(204)

    def test_delete_workspace_as_owner_succeeds(self):
        """Test that owner can delete workspace."""
        ws_id = self.second_workspace.id
        self.delete(f'/api/workspaces/{ws_id}', **self.auth_headers())
        self.assertStatus(204)

        self.assertFalse(Workspace.objects.filter(id=ws_id).exists())

    def test_delete_workspace_as_non_owner_fails(self):
        """Test that non-owner cannot delete workspace."""
        non_owner = UserFactory(current_workspace=self.second_workspace)
        WorkspaceMemberFactory(
            workspace=self.second_workspace,
            user=non_owner,
            role='admin',
        )

        token = create_access_token(non_owner)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.delete(f'/api/workspaces/{self.second_workspace.id}', **headers)
        self.assertStatus(403)
        self.assertEqual(len(mail.outbox), 0)

    def test_delete_nonexistent_workspace_returns_404(self):
        """Test that deleting nonexistent workspace returns 404."""
        self.delete('/api/workspaces/99999', **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(len(mail.outbox), 0)

    def test_delete_non_member_returns_404(self):
        """Test that deleting a workspace where user is not a member returns 404."""
        non_member = UserFactory()
        token = create_access_token(non_member)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.delete(f'/api/workspaces/{self.second_workspace.id}', **headers)
        self.assertStatus(404)
        self.assertEqual(len(mail.outbox), 0)

    def test_delete_workspace_without_auth_fails(self):
        """Test that deleting workspace without authentication fails."""
        self.delete(f'/api/workspaces/{self.second_workspace.id}')
        self.assertStatus(401)
        self.assertEqual(len(mail.outbox), 0)

    def test_delete_only_workspace_returns_204(self):
        """Test that deleting the user's only workspace returns 204 and sets current_workspace to None."""
        single_ws_user = UserFactory(current_workspace=self.workspace)
        WorkspaceMemberFactory(
            workspace=self.workspace,
            user=single_ws_user,
            role='owner',
        )

        token = create_access_token(single_ws_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.delete(f'/api/workspaces/{self.workspace.id}', **headers)
        self.assertStatus(204)

        single_ws_user.refresh_from_db()
        self.assertIsNone(single_ws_user.current_workspace_id)

    def test_delete_workspace_where_member_has_no_other_workspace_returns_204(self):
        """Test that deleting a workspace where a member has no other workspace returns 204 and sets current_workspace to None."""
        sole_member = UserFactory(current_workspace=self.second_workspace)
        WorkspaceMemberFactory(workspace=self.second_workspace, user=sole_member, role='member')

        self.delete(f'/api/workspaces/{self.second_workspace.id}', **self.auth_headers())
        self.assertStatus(204)

        sole_member.refresh_from_db()
        self.assertIsNone(sole_member.current_workspace_id)


# =============================================================================
# Leave Workspace Edge Case Tests
# =============================================================================


class TestLeaveWorkspaceCurrentWorkspace(WorkspaceTestCase):
    """Tests for leave workspace affecting current_workspace."""

    def test_leave_current_workspace_switches_to_next(self):
        """Test that leaving current workspace switches to another available one."""
        ws_to_leave = WorkspaceFactory(name='To Leave')
        WorkspaceMemberFactory(workspace=ws_to_leave, user=self.member_user, role='member')

        token = self.create_token_for_user(self.member_user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.member_user.current_workspace = ws_to_leave
        self.member_user.save()

        self.post(f'/api/workspaces/{ws_to_leave.id}/members/leave', {}, **headers)
        self.assertStatus(200)

        self.member_user.refresh_from_db()
        self.assertIsNotNone(self.member_user.current_workspace)
        self.assertNotEqual(self.member_user.current_workspace_id, ws_to_leave.id)


class TestWorkspaceJWTAuth400(APIClientMixin, TestCase):
    """Tests for WorkspaceJWTAuth returning 400 when no workspace is active."""

    def setUp(self):
        """Set up test data."""
        APIClientMixin.setUp(self)

    def test_workspace_scoped_endpoint_returns_400_without_active_workspace(self):
        """A valid JWT with no current_workspace_id should get 400 on workspace-scoped endpoints."""
        user = UserFactory(current_workspace=None)
        token = create_access_token(user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}
        self.get('/api/workspaces/current', **headers)
        self.assertStatus(400)

    def test_workspace_scoped_endpoints_return_400_without_active_workspace(self):
        """Multiple workspace-scoped endpoints should return 400 when user has no current_workspace."""
        user = UserFactory(current_workspace=None)
        token = create_access_token(user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        endpoints = [
            '/api/workspaces/current',
            '/api/accounts',
            '/api/workspaces/enabled-currencies',
            '/api/transactions',
            '/api/budgets',
        ]

        for endpoint in endpoints:
            with self.subTest(endpoint=endpoint):
                self.get(endpoint, **headers)
                self.assertStatus(400)

    def test_write_endpoints_return_400_without_active_workspace(self):
        """Write endpoints should also return 400 (not 403) when no workspace is active."""
        user = UserFactory(current_workspace=None)
        token = create_access_token(user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.post(
            '/api/transactions',
            {
                'date': '2025-01-15',
                'description': 'x',
                'amount': '10',
                'type': 'expense',
            },
            **headers,
        )
        self.assertStatus(400)

        self.delete('/api/accounts/1', **headers)
        self.assertStatus(400)


class TestWorkspaceJWTAuthMembership(APIClientMixin, TestCase):
    """Tests for WorkspaceJWTAuth verifying workspace membership."""

    def setUp(self):
        """Set up test data."""
        APIClientMixin.setUp(self)

    def test_workspace_scoped_endpoint_returns_403_for_non_member(self):
        """A user with current_workspace_id pointing to a workspace they are not a member of gets 403."""
        workspace = WorkspaceFactory(name='Test Workspace')

        user = UserFactory(current_workspace=workspace)
        token = create_access_token(user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.get('/api/accounts', **headers)
        self.assertStatus(403)

    def test_workspace_scoped_endpoint_returns_200_for_valid_member(self):
        """A valid member of the workspace gets 200 on workspace-scoped endpoints."""
        workspace = WorkspaceFactory(name='Test Workspace')

        user = UserFactory(current_workspace=workspace)
        WorkspaceMemberFactory(workspace=workspace, user=user, role='member')
        token = create_access_token(user)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.get('/api/accounts', **headers)
        self.assertStatus(200)


class TestViewerCannotWrite(AuthMixin, APIClientMixin, TestCase):
    """Tests verifying viewer role is rejected on write endpoints."""

    user_role = 'viewer'

    def setUp(self):
        super().setUp()

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.account = AccountFactory(workspace=self.workspace, name='Main')
        self.plan_budget = PlanBudgetFactory(workspace=self.workspace)
        self.category = CategoryFactory(
            budget=self.plan_budget,
            workspace=self.workspace,
            name='Groceries',
            created_by=self.user,
        )

    def test_viewer_cannot_create_account(self):
        payload = {'name': 'New Account', 'currency_code': 'PLN'}
        self.post('/api/accounts', payload, **self.auth_headers())
        self.assertStatus(403)

    def test_viewer_cannot_update_account(self):
        payload = {'name': 'Updated Name'}
        self.put(f'/api/accounts/{self.account.id}', payload, **self.auth_headers())
        self.assertStatus(403)

    def test_viewer_cannot_delete_account(self):
        self.delete(f'/api/accounts/{self.account.id}', **self.auth_headers())
        self.assertStatus(403)

    def test_viewer_cannot_create_transaction(self):
        payload = {
            'date': '2025-01-15',
            'description': 'Test',
            'amount': '100.00',
            'type': 'expense',
            'account_id': self.account.id,
        }
        self.post('/api/transactions', payload, **self.auth_headers())
        self.assertStatus(403)

    def test_viewer_cannot_update_category(self):
        payload = {'name': 'Updated Category'}
        self.put(f'/api/budgets/{self.plan_budget.id}/categories/{self.category.id}', payload, **self.auth_headers())
        self.assertStatus(403)

    def test_viewer_cannot_delete_category(self):
        self.delete(f'/api/budgets/{self.plan_budget.id}/categories/{self.category.id}', **self.auth_headers())
        self.assertStatus(403)

    def test_viewer_cannot_set_category_budget(self):
        period = PeriodService.get_or_create_for_date(self.user, self.plan_budget, date(2025, 1, 15))
        payload = {
            'category_id': self.category.id,
            'currency_code': 'PLN',
            'amount': '200.00',
        }
        self.put(
            f'/api/budgets/{self.plan_budget.id}/periods/{period.id}/category-budgets',
            payload,
            **self.auth_headers(),
        )
        self.assertStatus(403)

    def test_viewer_can_read_accounts(self):
        self.get('/api/accounts', **self.auth_headers())
        self.assertStatus(200)

    def test_viewer_can_read_transactions(self):
        self.get('/api/transactions', **self.auth_headers())
        self.assertStatus(200)
