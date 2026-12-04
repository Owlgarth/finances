"""Tests for POST /api/workspaces/{workspace_id}/transfer-ownership (D29)."""

from django.core import mail
from django.test import TestCase

from common.auth import create_access_token
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from users.models import User
from users.services import UserService
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import WorkspaceMember
from workspaces.services import WorkspaceMemberService


class WorkspaceOwnershipTestCase(APIClientMixin, AuthMixin, TestCase):
    """Owner (self.user) plus one admin and one member in the workspace."""

    def setUp(self):
        APIClientMixin.setUp(self)
        AuthMixin.setUp(self)

        self.admin_user = UserFactory(email='admin@example.com', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=self.admin_user, role='admin')

        self.member_user = UserFactory(email='member@example.com', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=self.member_user, role='member')

    def transfer(self, member_user_id: int, **kwargs):
        """POST the transfer endpoint for the given target user id."""
        return self.post(
            f'/api/workspaces/{self.workspace.id}/transfer-ownership',
            {'member_user_id': member_user_id},
            **kwargs,
        )

    def headers_for(self, user) -> dict:
        return {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(user)}'}

    def assert_member_role(self, user, role):
        member = WorkspaceMember.objects.get(workspace=self.workspace, user=user)
        self.assertEqual(member.role, role)


class TestTransferOwnership(WorkspaceOwnershipTestCase):
    """Endpoint behavior: happy path, permission gates, bad targets."""

    def test_transfer_swaps_roles_and_owner(self):
        data = self.transfer(self.member_user.id, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['user_id'], self.member_user.id)
        self.assertEqual(data['former_owner_id'], self.user.id)

        self.assert_member_role(self.user, 'admin')
        self.assert_member_role(self.member_user, 'owner')

        self.workspace.refresh_from_db()
        self.assertEqual(self.workspace.owner_id, self.member_user.id)

    def test_transfer_to_current_owner_fails_400(self):
        """The no-op case (target is the current owner, incl. self-transfer) is an error."""
        self.transfer(self.user.id, **self.auth_headers())
        self.assertStatus(400)

        # Nothing changed: roles and the owner FK are untouched.
        self.assert_member_role(self.user, 'owner')
        self.assert_member_role(self.member_user, 'member')
        self.workspace.refresh_from_db()
        self.assertEqual(self.workspace.owner_id, self.user.id)
        self.assertEqual(len(mail.outbox), 0)

    def test_non_member_target_fails_404(self):
        outsider = UserFactory(email='outsider@example.com')
        self.transfer(outsider.id, **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(len(mail.outbox), 0)

    def test_member_of_another_workspace_fails_404(self):
        """A member id from a different workspace is 404 too (workspace-scoped lookup)."""
        other = WorkspaceFactory(name='Other Workspace')
        outsider = UserFactory(email='outsider@example.com', current_workspace=other)
        WorkspaceMemberFactory(workspace=other, user=outsider, role='member')

        self.transfer(outsider.id, **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(len(mail.outbox), 0)

    def test_unknown_target_id_fails_404(self):
        self.transfer(99999, **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(len(mail.outbox), 0)

    def test_admin_cannot_transfer(self):
        self.transfer(self.member_user.id, **self.headers_for(self.admin_user))
        self.assertStatus(403)
        self.assert_member_role(self.user, 'owner')
        self.assertEqual(len(mail.outbox), 0)

    def test_member_cannot_transfer(self):
        self.transfer(self.admin_user.id, **self.headers_for(self.member_user))
        self.assertStatus(403)
        self.assert_member_role(self.user, 'owner')
        self.assertEqual(len(mail.outbox), 0)

    def test_non_member_caller_fails_404(self):
        """A signed-in non-member gets the same 404 as an unknown workspace."""
        outsider = UserFactory(email='outsider@example.com')
        self.transfer(self.member_user.id, **self.headers_for(outsider))
        self.assertStatus(404)
        self.assertEqual(len(mail.outbox), 0)

    def test_without_auth_fails_401(self):
        self.transfer(self.member_user.id)
        self.assertStatus(401)
        self.assertEqual(len(mail.outbox), 0)


class TestOwnershipTransferAfterEffects(WorkspaceOwnershipTestCase):
    """Done criterion: after a transfer the former owner can leave and delete their account."""

    def test_former_owner_can_leave_after_transfer(self):
        self.transfer(self.member_user.id, **self.auth_headers())
        self.assertStatus(200)

        self.post(f'/api/workspaces/{self.workspace.id}/members/leave', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertFalse(WorkspaceMember.objects.filter(workspace=self.workspace, user=self.user).exists())

    def test_new_owner_cannot_leave_after_transfer(self):
        """The ownership lock moves with the role: only the NEW owner is locked in."""
        self.transfer(self.member_user.id, **self.auth_headers())
        self.assertStatus(200)

        self.post(f'/api/workspaces/{self.workspace.id}/members/leave', {}, **self.headers_for(self.member_user))
        self.assertStatus(400)
        self.assertTrue(WorkspaceMember.objects.filter(workspace=self.workspace, user=self.member_user).exists())

    def test_owner_blocks_deletion_before_transfer(self):
        result = UserService.check_deletion(self.user)
        self.assertFalse(result['can_delete'])
        self.assertEqual(result['blocking_workspaces'][0]['id'], self.workspace.id)

    def test_former_owner_can_delete_account_after_transfer(self):
        self.transfer(self.member_user.id, **self.auth_headers())
        self.assertStatus(200)

        check = UserService.check_deletion(self.user)
        self.assertTrue(check['can_delete'])
        self.assertIsNone(check['blocking_workspaces'])

        UserService.delete_account(self.user, self.user_password)
        self.assertFalse(User.objects.filter(id=self.user.id).exists())

        # The workspace survives the former owner: ownership was re-pointed.
        self.workspace.refresh_from_db()
        self.assertEqual(self.workspace.owner_id, self.member_user.id)


class TestTransferOwnershipEmails(TestCase):
    """Service-level: both parties notified on success, nobody on failure."""

    @staticmethod
    def _make_workspace():
        workspace = WorkspaceFactory(name='Team')
        owner = UserFactory(full_name='Owner', email='owner@example.com', current_workspace=workspace)
        WorkspaceMemberFactory(workspace=workspace, user=owner, role='owner')
        # Keep the FK consistent with the membership role (AuthMixin does the same).
        workspace.owner = owner
        workspace.save()
        member = UserFactory(full_name='Member', email='member@example.com', current_workspace=workspace)
        WorkspaceMemberFactory(workspace=workspace, user=member, role='member')
        return workspace, owner, member

    def test_success_notifies_both_parties(self):
        workspace, owner, member = self._make_workspace()

        WorkspaceMemberService.transfer_ownership(owner, workspace.id, member.id)

        self.assertEqual(len(mail.outbox), 2)
        by_recipient = {msg.to[0]: msg for msg in mail.outbox}
        self.assertEqual(
            by_recipient['member@example.com'].subject,
            'You are now the owner of Team \u2014 Owlgarth Finances',
        )
        self.assertEqual(
            by_recipient['owner@example.com'].subject,
            'Member is now the owner of Team \u2014 Owlgarth Finances',
        )
        # Bodies carry the counterpart's name and the workspace (both
        # templates rendered - a delivered email renders .txt and .html).
        self.assertIn('Owner', by_recipient['member@example.com'].body)
        self.assertIn('Team', by_recipient['member@example.com'].body)
        self.assertIn('Member', by_recipient['owner@example.com'].body)
        self.assertIn('Team', by_recipient['owner@example.com'].body)

    def test_no_op_transfer_sends_no_email(self):
        workspace, owner, _member = self._make_workspace()

        with self.assertRaises(Exception):
            WorkspaceMemberService.transfer_ownership(owner, workspace.id, owner.id)
        self.assertEqual(len(mail.outbox), 0)

    def test_non_owner_caller_raises_and_sends_no_email(self):
        """Defense in depth: the service re-checks the caller's role itself."""
        workspace, owner, member = self._make_workspace()

        with self.assertRaises(Exception):
            WorkspaceMemberService.transfer_ownership(member, workspace.id, member.id)
        self.assertEqual(len(mail.outbox), 0)

        # State is untouched after the rejected call.
        member_row = WorkspaceMember.objects.get(workspace=workspace, user=member)
        self.assertEqual(member_row.role, 'member')
        workspace.refresh_from_db()
        self.assertEqual(workspace.owner_id, owner.id)
