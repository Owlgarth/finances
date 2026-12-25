"""Tests for GDPR account deletion (Right to Erasure)."""

from django.contrib.auth import get_user_model
from django.core import mail
from django.test import TestCase

from common.tests.factories import UserFactory
from common.tests.helpers import create_other_workspace
from common.tests.mixins import AuthMixin
from notifications.factories import NotificationFactory
from notifications.models import Notification, NotificationSettings
from workspaces.factories import WorkspaceMemberFactory
from workspaces.models import Workspace, WorkspaceMember

User = get_user_model()


class AccountDeletionTests(AuthMixin, TestCase):
    """Tests for GDPR account deletion (Right to Erasure)."""

    def test_delete_account_success(self):
        """Solo workspace owner can delete account. User, workspace, and all data are deleted."""
        workspace_id = self.workspace.id

        response = self.client.delete(
            '/api/users/me',
            {'password': self.user_password},
            content_type='application/json',
            **self.auth_headers(),
        )

        self.assertEqual(response.status_code, 200)
        self.assertFalse(User.objects.filter(id=self.user.id).exists())
        self.assertFalse(Workspace.objects.filter(id=workspace_id).exists())

    def test_delete_account_wrong_password(self):
        """Deletion with wrong password is a business failure: 400 with the stable invalid_password code."""
        response = self.client.delete(
            '/api/users/me',
            {'password': 'wrongpassword'},
            content_type='application/json',
            **self.auth_headers(),
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()['code'], 'invalid_password')
        self.assertEqual(len(mail.outbox), 0)
        self.assertTrue(User.objects.filter(id=self.user.id).exists())

    def test_delete_account_blocked_by_shared_workspace(self):
        """Cannot delete if user owns a workspace with other members."""
        other_user = UserFactory(email='other@test.com')
        WorkspaceMemberFactory(workspace=self.workspace, user=other_user, role='member')

        response = self.client.delete(
            '/api/users/me',
            {'password': self.user_password},
            content_type='application/json',
            **self.auth_headers(),
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(len(mail.outbox), 0)
        self.assertTrue(User.objects.filter(id=self.user.id).exists())

    def test_delete_removes_membership_from_others_workspace(self):
        """When deleted, user's memberships in other workspaces are removed."""
        other_ws, other_owner, _ = create_other_workspace(
            owner_email='owner@test.com', workspace_name='Other Workspace'
        )
        WorkspaceMemberFactory(workspace=other_ws, user=self.user, role='member')

        self.client.delete(
            '/api/users/me',
            {'password': self.user_password},
            content_type='application/json',
            **self.auth_headers(),
        )

        # Other workspace still exists, but our membership is gone
        self.assertTrue(Workspace.objects.filter(id=other_ws.id).exists())
        self.assertFalse(WorkspaceMember.objects.filter(user_id=self.user.id).exists())

    def test_deletion_check_accurate(self):
        """Pre-deletion check returns accurate counts."""
        response = self.client.get('/api/users/me/deletion-check', **self.auth_headers())

        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data['can_delete'])
        self.assertIn(self.workspace.name, data['solo_workspaces'])

    def test_delete_account_sends_confirmation_email(self):
        """Successful account deletion sends a confirmation email to the user."""
        user_email = self.user.email

        with self.captureOnCommitCallbacks(execute=True):
            self.client.delete(
                '/api/users/me',
                {'password': self.user_password},
                content_type='application/json',
                **self.auth_headers(),
            )

        self.assertEqual(len(mail.outbox), 1)
        sent = mail.outbox[0]
        self.assertIn(user_email, sent.to)
        self.assertIn('deleted', sent.subject.lower())
        self.assertIn('permanently deleted', sent.body)
        self.assertTrue(len(sent.alternatives) > 0)
        self.assertEqual(sent.alternatives[0][1], 'text/html')
        self.assertIn('permanently deleted', sent.alternatives[0][0])

    def test_deletion_check_blocked_when_shared_workspace(self):
        """Pre-deletion check shows blocked when user owns shared workspace."""
        other_user = UserFactory(email='other@test.com')
        WorkspaceMemberFactory(workspace=self.workspace, user=other_user, role='member')

        response = self.client.get('/api/users/me/deletion-check', **self.auth_headers())

        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertFalse(data['can_delete'])
        self.assertIsNotNone(data['blocking_workspaces'])
        self.assertEqual(len(data['blocking_workspaces']), 1)

    def test_preferences_deleted_on_account_deletion(self):
        """UserPreferences are explicitly deleted on account deletion (defense-in-depth)."""
        from users.models import UserPreferences

        UserPreferences.objects.create(user=self.user)

        self.client.delete(
            '/api/users/me',
            {'password': self.user_password},
            content_type='application/json',
            **self.auth_headers(),
        )

        self.assertFalse(User.objects.filter(id=self.user.id).exists())
        self.assertFalse(UserPreferences.objects.filter(user_id=self.user.id).exists())

    def test_reminders_and_their_settings_are_deleted_with_the_account(self):
        shared = WorkspaceMemberFactory(user=self.user, role='member').workspace
        NotificationFactory(user=self.user, workspace=shared)
        NotificationSettings.objects.create(user=self.user).muted_workspaces.add(shared)

        self.client.delete(
            '/api/users/me',
            {'password': self.user_password},
            content_type='application/json',
            **self.auth_headers(),
        )

        self.assertFalse(User.objects.filter(id=self.user.id).exists())
        self.assertFalse(Notification.objects.exists())
        self.assertFalse(NotificationSettings.objects.exists())

    def test_bookmarks_deleted_on_account_deletion(self):
        """Bookmarks are explicitly deleted on account deletion (defense-in-depth)."""
        from bookmarks.factories import BookmarkFactory
        from bookmarks.models import Bookmark
        from budgeting.factories import BudgetFactory

        budget = BudgetFactory(workspace=self.workspace)
        BookmarkFactory(
            user=self.user,
            workspace=self.workspace,
            budget=budget,
            currency_code='PLN',
            created_by=self.user,
            updated_by=self.user,
        )

        self.client.delete(
            '/api/users/me',
            {'password': self.user_password},
            content_type='application/json',
            **self.auth_headers(),
        )

        self.assertFalse(User.objects.filter(id=self.user.id).exists())
        self.assertEqual(Bookmark.objects.filter(user_id=self.user.id).count(), 0)

    def test_favorites_deleted_on_account_deletion(self):
        """Favorites are explicitly deleted on account deletion (defense-in-depth)."""
        from budgeting.factories import BudgetFactory
        from categories.factories import CategoryFactory
        from favorites.factories import TransactionFavoriteFactory
        from favorites.models import TransactionFavorite

        budget = BudgetFactory(workspace=self.workspace)
        category = CategoryFactory(budget=budget, workspace=self.workspace)
        TransactionFavoriteFactory(
            user=self.user,
            workspace=self.workspace,
            category=category,
            created_by=self.user,
            updated_by=self.user,
        )

        self.client.delete(
            '/api/users/me',
            {'password': self.user_password},
            content_type='application/json',
            **self.auth_headers(),
        )

        self.assertFalse(User.objects.filter(id=self.user.id).exists())
        self.assertEqual(TransactionFavorite.objects.filter(user_id=self.user.id).count(), 0)

    def test_member_settings_deleted_on_account_deletion(self):
        """Per-workspace view settings are explicitly deleted on account deletion (defense-in-depth)."""
        from workspaces.factories import UserWorkspaceSettingsFactory
        from workspaces.models import UserWorkspaceSettings

        UserWorkspaceSettingsFactory(
            workspace=self.workspace,
            user=self.user,
            created_by=self.user,
            updated_by=self.user,
        )

        self.client.delete(
            '/api/users/me',
            {'password': self.user_password},
            content_type='application/json',
            **self.auth_headers(),
        )

        self.assertFalse(User.objects.filter(id=self.user.id).exists())
        self.assertEqual(UserWorkspaceSettings.objects.filter(user_id=self.user.id).count(), 0)

    def test_consent_records_survive_account_deletion(self):
        """Consent records should be retained (with user=NULL) after account deletion."""
        from users.models import UserConsent

        UserConsent.objects.create(user=self.user, consent_type='terms_of_service', version='1.0')
        UserConsent.objects.create(user=self.user, consent_type='privacy_policy', version='1.0')
        consent_ids = list(UserConsent.objects.filter(user=self.user).values_list('id', flat=True))

        self.client.delete(
            '/api/users/me',
            {'password': self.user_password},
            content_type='application/json',
            **self.auth_headers(),
        )

        # User is gone, but consent records survive with user=NULL
        self.assertFalse(User.objects.filter(id=self.user.id).exists())
        surviving = UserConsent.objects.filter(id__in=consent_ids)
        self.assertEqual(surviving.count(), 2)
        for consent in surviving:
            self.assertIsNone(consent.user)
