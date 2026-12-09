"""Tests for workspace invitation emails (D22).

Unknown addresses receive the accept-link invitation (email/workspace_invitation);
existing addresses still receive the immediate-add email
(email/workspace_invitation_existing). The old password-shared and
set-password emails are gone: the invitee sets their own password at accept.
"""

import re
from types import SimpleNamespace

from django.core import mail
from django.test import TestCase

from common.tests.factories import UserFactory
from core.legal import get_privacy, get_terms
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import WorkspaceInvitation
from workspaces.services import WorkspaceInvitationService, WorkspaceMemberService

# The capture class cannot cross an escaped '&' (none expected: single-param
# URL), so a greedy match cannot silently un-pin the autoescape regression.
INVITE_URL_PATTERN = r'/invite\?token=([^\s]+)'


class TestUnknownAddressInvitationEmail(TestCase):
    """The unknown-address branch of members/add emails the accept-link invitation."""

    def setUp(self):
        self.workspace = WorkspaceFactory(name='Finance Team')
        self.admin = UserFactory(full_name='Admin User')
        WorkspaceMemberFactory(workspace=self.workspace, user=self.admin, role='admin')

    def _invite(self, email, role='member'):
        return WorkspaceMemberService.add_member(self.admin, self.workspace.id, SimpleNamespace(email=email, role=role))

    def test_unknown_address_receives_invitation_email(self):
        self._invite('newinvite@example.com')

        self.assertEqual(len(mail.outbox), 1)
        email = mail.outbox[0]
        self.assertEqual(email.to, ['newinvite@example.com'])
        self.assertIn('invited', email.subject.lower())
        self.assertIn('Finance Team', email.subject)
        self.assertIn('Finance Team', email.body)

    def test_invitation_email_contains_plain_accept_link(self):
        self._invite('link@example.com')

        email = mail.outbox[0]
        match = re.search(INVITE_URL_PATTERN, email.body)
        self.assertIsNotNone(match)
        self.assertNotIn('&amp;', email.body)
        # The HTML alternative carries the same URL
        html = email.alternatives[0][0]
        self.assertIn(match.group(0), html)

    def test_invitation_email_link_is_consumable(self):
        """The token in the email body maps to the invitation's stored hash and
        completes a real accept (create-account roundtrip)."""
        self._invite('roundtrip@example.com')

        body = mail.outbox[0].body
        raw_token = re.search(INVITE_URL_PATTERN, body).group(1)
        invitation = WorkspaceInvitation.objects.get(email='roundtrip@example.com')
        self.assertEqual(invitation.token_hash, WorkspaceInvitation.hash_token(raw_token))

        result = WorkspaceInvitationService.accept(
            raw_token=raw_token,
            password='roundtrip-pass-1',
            full_name='Roundtrip',
            accepted_terms_version=get_terms()['version'],
            accepted_privacy_version=get_privacy()['version'],
        )
        self.assertIn('user_id', result)
        invitation.refresh_from_db()
        self.assertIsNotNone(invitation.accepted_at)

    def test_resend_email_carries_fresh_token(self):
        """Resend rotates the token: the new email's link matches the rotated hash."""
        self._invite('fresh@example.com')
        first_token = re.search(INVITE_URL_PATTERN, mail.outbox[0].body).group(1)
        invitation = WorkspaceInvitation.objects.get(email='fresh@example.com')

        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            WorkspaceInvitationService.resend(self.admin, self.workspace.id, invitation.id)
        self.assertEqual(len(callbacks), 1)
        self.assertEqual(len(mail.outbox), 2)

        second_token = re.search(INVITE_URL_PATTERN, mail.outbox[1].body).group(1)
        self.assertNotEqual(first_token, second_token)
        invitation = WorkspaceInvitation.objects.get(email='fresh@example.com')
        self.assertEqual(invitation.token_hash, WorkspaceInvitation.hash_token(second_token))


class TestExistingUserInvitationEmail(TestCase):
    def test_add_existing_user_sends_invitation_email(self):
        workspace = WorkspaceFactory(name='Existing Team')
        admin = UserFactory(full_name='Admin User')
        WorkspaceMemberFactory(workspace=workspace, user=admin, role='admin')
        existing_user = UserFactory(email='existing@example.com', full_name='Existing User')

        WorkspaceMemberService.add_member(
            admin, workspace.id, SimpleNamespace(email=existing_user.email, role='member')
        )

        self.assertEqual(len(mail.outbox), 1)
        email = mail.outbox[0]
        self.assertEqual(email.to, ['existing@example.com'])
        self.assertIn('added', email.subject.lower())
        self.assertIn('Existing Team', email.subject)
        self.assertIn('Existing Team', email.body)
        # The existing-user email carries no accept link (nothing to accept)
        self.assertNotIn('/invite?token=', email.body)
