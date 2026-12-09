"""Tests for workspace email invitations (D22): model, service, endpoints, accept flow."""

import re
from datetime import timedelta
from types import SimpleNamespace

from django.contrib.auth.hashers import check_password
from django.core import mail
from django.db import IntegrityError, connection
from django.db import transaction as db_transaction
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from common.auth import create_access_token
from common.exceptions import ValidationError
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from core.legal import get_privacy, get_terms
from users.models import ConsentType, User, UserConsent
from workspaces.exceptions import (
    WorkspaceInvitationConsentRequiredError,
    WorkspaceInvitationInvalidError,
    WorkspaceInvitationNotPendingError,
    WorkspaceInvitationTermsVersionInvalidError,
    WorkspaceMemberAlreadyExistsError,
    WorkspaceMemberLimitReachedError,
)
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import WorkspaceInvitation, WorkspaceMember
from workspaces.services import WorkspaceInvitationService, WorkspaceMemberService

# The capture class cannot cross an escaped '&' (none expected: single-param
# URL), so a greedy match cannot silently un-pin the autoescape regression.
INVITE_URL_PATTERN = r'/invite\?token=([^\s]+)'


def add_data(email, role='member'):
    """add_member payload stand-in (only email and role exist post-D22)."""
    return SimpleNamespace(email=email, role=role)


class TestInvitationModel(TestCase):
    def test_hash_token_roundtrip(self):
        raw = WorkspaceInvitation.generate_token()
        self.assertEqual(len(raw), 43)
        digest = WorkspaceInvitation.hash_token(raw)
        self.assertEqual(len(digest), 64)
        self.assertNotEqual(digest, raw)
        self.assertEqual(WorkspaceInvitation.hash_token(raw), digest)

    def test_deleting_workspace_deletes_invitations(self):
        """Deleting a workspace deletes its invitations (FK CASCADE, D22 data rule)."""
        workspace = WorkspaceFactory(name='Doomed')
        admin = UserFactory()
        WorkspaceMemberFactory(workspace=workspace, user=admin, role='owner')
        WorkspaceInvitationService.create(
            admin_user=admin, workspace=workspace, email='gone@example.com', role='viewer'
        )
        self.assertEqual(WorkspaceInvitation.objects.count(), 1)

        workspace.delete()

        self.assertEqual(WorkspaceInvitation.objects.count(), 0)

    def test_invited_by_survives_inviter_deletion(self):
        """invited_by is SET_NULL: the invitation outlives its inviter's account."""
        workspace = WorkspaceFactory(name='Persistent')
        inviter = UserFactory()
        WorkspaceMemberFactory(workspace=workspace, user=inviter, role='admin')
        invitation, _raw = WorkspaceInvitationService.create(
            admin_user=inviter, workspace=workspace, email='outlives@example.com', role='member'
        )

        inviter.delete()
        invitation.refresh_from_db()

        self.assertIsNone(invitation.invited_by)
        self.assertEqual(invitation.email, 'outlives@example.com')

    def test_owner_role_rejected_by_db_constraint(self):
        """No owner invitations: the role check constraint is the DB-level guard."""
        workspace = WorkspaceFactory(name='No Owners')
        admin = UserFactory()
        WorkspaceMemberFactory(workspace=workspace, user=admin, role='owner')
        with self.assertRaises(IntegrityError):
            with db_transaction.atomic():  # SAVEPOINT - isolates the poisoned insert
                WorkspaceInvitation.objects.create(
                    workspace=workspace,
                    email='owner@example.com',
                    role='owner',
                    token_hash=WorkspaceInvitation.hash_token(WorkspaceInvitation.generate_token()),
                    invited_by=admin,
                    expires_at=timezone.now() + timedelta(days=7),
                )
        self.assertEqual(WorkspaceInvitation.objects.count(), 0)


class TestCreateInvitationService(TestCase):
    def setUp(self):
        self.workspace = WorkspaceFactory(name='Create Service')
        self.admin = UserFactory()
        WorkspaceMemberFactory(workspace=self.workspace, user=self.admin, role='admin')

    def test_create_stores_hash_not_raw_token(self):
        invitation, raw_token = WorkspaceInvitationService.create(
            admin_user=self.admin, workspace=self.workspace, email='hashed@example.com', role='member'
        )
        self.assertNotEqual(invitation.token_hash, raw_token)
        self.assertEqual(invitation.token_hash, WorkspaceInvitation.hash_token(raw_token))
        self.assertEqual(invitation.email, 'hashed@example.com')
        self.assertGreater(invitation.expires_at, timezone.now())
        expected_expiry = invitation.created_at + timedelta(days=7)
        self.assertLess(abs((invitation.expires_at - expected_expiry).total_seconds()), 5)

    def test_create_supersedes_prior_active_invitation(self):
        """A fresh invite for the same address revokes the previous active link."""
        first, first_raw = WorkspaceInvitationService.create(
            admin_user=self.admin, workspace=self.workspace, email='again@example.com', role='member'
        )
        second, second_raw = WorkspaceInvitationService.create(
            admin_user=self.admin, workspace=self.workspace, email='again@example.com', role='viewer'
        )

        first.refresh_from_db()
        self.assertIsNotNone(first.revoked_at)
        self.assertIsNone(second.revoked_at)
        self.assertNotEqual(first.token_hash, second.token_hash)
        # The superseded link is already dead
        with self.assertRaises(WorkspaceInvitationInvalidError):
            WorkspaceInvitationService.accept(raw_token=first_raw, password='whatever123', full_name=None)
        self.assertEqual(WorkspaceInvitation.objects.filter(email='again@example.com').count(), 2)

    def test_create_rejects_owner_role(self):
        with self.assertRaises(ValidationError):
            WorkspaceInvitationService.create(
                admin_user=self.admin, workspace=self.workspace, email='boss@example.com', role='owner'
            )
        self.assertEqual(WorkspaceInvitation.objects.count(), 0)


class InvitationTestBase(APIClientMixin, TestCase):
    """A workspace with an admin and one pending invitation; raw token in hand."""

    invite_email = 'invitee@example.com'

    def setUp(self):
        super().setUp()
        self.workspace = WorkspaceFactory(name='Invite Workspace')
        self.admin = UserFactory(email='admin@example.com', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=self.admin, role='admin')
        self.invitation, self.raw_token = WorkspaceInvitationService.create(
            admin_user=self.admin, workspace=self.workspace, email=self.invite_email, role='member'
        )

    def accept_url_payload(self, **overrides):
        payload = {
            'token': self.raw_token,
            'password': 'my-own-password-123',
            'full_name': 'Invitee',
            # Active-document versions, read dynamically: the strings move with
            # every legal-doc version bump, so tests must never hard-code them.
            'accepted_terms_version': get_terms()['version'],
            'accepted_privacy_version': get_privacy()['version'],
        }
        payload.update(overrides)
        return {key: value for key, value in payload.items() if value is not None or key == 'token'}

    def post_accept(self, **overrides):
        return self.post('/api/workspaces/invitations/accept', self.accept_url_payload(**overrides))


class TestAcceptNewAccount(InvitationTestBase):
    """Anonymous accept: the invitee creates the account with their own password."""

    def test_accept_creates_account_with_own_password(self):
        data = self.post_accept()
        self.assertStatus(200)
        # Locale-independent: one message key, no ids on the wire
        self.assertEqual(set(data), {'message'})

        invitee = WorkspaceMember.objects.get(workspace=self.workspace, user__email=self.invite_email).user
        self.assertTrue(check_password('my-own-password-123', invitee.password))
        invitation = WorkspaceInvitation.objects.get(pk=self.invitation.pk)
        self.assertIsNotNone(invitation.accepted_at)
        self.assertIsNone(invitation.revoked_at)

    def test_accept_sets_current_workspace_and_enables_login(self):
        self.post_accept()
        self.assertStatus(200)

        invitee = WorkspaceMember.objects.get(workspace=self.workspace, user__email=self.invite_email).user
        invitee.refresh_from_db()
        self.assertEqual(invitee.current_workspace_id, self.workspace.id)

        login = self.post('/api/auth/login', {'email': self.invite_email, 'password': 'my-own-password-123'})
        self.assertStatus(200)
        self.assertIn('access_token', login)

    def test_accept_requires_password_for_unknown_address(self):
        data = self.post_accept(password=None)
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_password_required')
        self.assertFalse(WorkspaceMember.objects.filter(workspace=self.workspace).exclude(user=self.admin).exists())

    def test_accept_unknown_token_fails_generic(self):
        data = self.post_accept(token='not-a-real-token')
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_invalid')
        self.assertEqual(len(mail.outbox), 0)
        self.assertFalse(User.objects.filter(email=self.invite_email).exists())

    def test_accept_expired_link_fails(self):
        self.invitation.expires_at = timezone.now() - timedelta(days=1)
        self.invitation.save(update_fields=['expires_at'])

        data = self.post_accept()
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_invalid')
        self.assertFalse(WorkspaceMember.objects.filter(workspace=self.workspace).exclude(user=self.admin).exists())

    def test_accept_revoked_link_fails(self):
        WorkspaceInvitationService.revoke(self.workspace.id, self.invitation.id)

        data = self.post_accept()
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_invalid')
        self.assertFalse(WorkspaceMember.objects.filter(workspace=self.workspace).exclude(user=self.admin).exists())

    def test_accept_is_single_use(self):
        self.post_accept()
        self.assertStatus(200)

        data = self.post_accept()
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_invalid')
        # Admin + exactly one accepted invitee - the second accept added nothing
        self.assertEqual(WorkspaceMember.objects.filter(workspace=self.workspace).count(), 2)

    def test_accept_existing_address_anonymous_prompts_signin(self):
        """The invited address registered in the meantime: anonymous link holders
        are told to sign in; the invitation stays pending."""
        UserFactory(email=self.invite_email)

        data = self.post_accept()
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_account_exists')

        invitation = WorkspaceInvitation.objects.get(pk=self.invitation.pk)
        self.assertIsNone(invitation.accepted_at)
        self.assertEqual(WorkspaceMember.objects.filter(workspace=self.workspace).count(), 1)

    def test_accept_member_limit_reached(self):
        from django.conf import settings

        for _ in range(settings.WORKSPACE_MAX_MEMBERS - 1):
            member = UserFactory()
            WorkspaceMemberFactory(workspace=self.workspace, user=member, role='member')
        self.assertEqual(
            WorkspaceMember.objects.filter(workspace=self.workspace).count(), settings.WORKSPACE_MAX_MEMBERS
        )

        data = self.post_accept()
        self.assertStatus(400)
        self.assertEqual(data['code'], 'member_limit_reached')
        # No invitee joined: still exactly the admin + the filler members
        self.assertEqual(
            WorkspaceMember.objects.filter(workspace=self.workspace).count(),
            settings.WORKSPACE_MAX_MEMBERS,
        )


class TestAcceptConsent(InvitationTestBase):
    """The new-account accept path records the consent rows register records;
    a missing or stale version answers 400 with nothing written."""

    def test_accept_new_account_records_both_consents(self):
        self.post_accept()
        self.assertStatus(200)

        invitee = WorkspaceMember.objects.get(workspace=self.workspace, user__email=self.invite_email).user
        consents = UserConsent.objects.filter(user=invitee)
        self.assertEqual(
            {(row.consent_type, row.version) for row in consents},
            {
                (ConsentType.TERMS_OF_SERVICE, get_terms()['version']),
                (ConsentType.PRIVACY_POLICY, get_privacy()['version']),
            },
        )
        # The endpoint passes the request client IP, mirroring register
        self.assertTrue(all(row.ip_address == '127.0.0.1' for row in consents))
        self.assertTrue(all(row.withdrawn_at is None for row in consents))

    def test_accept_missing_consent_versions_rejected(self):
        data = self.post_accept(accepted_terms_version=None, accepted_privacy_version=None)
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_consent_required')
        # Nothing half-created: no account, no consent rows, invitation still pending
        self.assertFalse(User.objects.filter(email=self.invite_email).exists())
        self.assertEqual(UserConsent.objects.count(), 0)
        self.assertIsNone(WorkspaceInvitation.objects.get(pk=self.invitation.pk).accepted_at)

    def test_accept_missing_privacy_version_rejected(self):
        """Per-field requiredness: terms alone does not satisfy the new-account path."""
        data = self.post_accept(accepted_privacy_version=None)
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_consent_required')
        self.assertFalse(User.objects.filter(email=self.invite_email).exists())

    def test_accept_stale_terms_version_rejected(self):
        data = self.post_accept(accepted_terms_version='0.0')
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_terms_version_invalid')
        # Register-parity wording, naming the active version
        self.assertIn(f'Must accept current Terms of Service version ({get_terms()["version"]})', data['detail'])
        self.assertFalse(User.objects.filter(email=self.invite_email).exists())
        self.assertEqual(UserConsent.objects.count(), 0)
        self.assertIsNone(WorkspaceInvitation.objects.get(pk=self.invitation.pk).accepted_at)

    def test_accept_stale_privacy_version_rejected(self):
        data = self.post_accept(accepted_privacy_version='0.0')
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_privacy_version_invalid')
        self.assertIn(f'Must accept current Privacy Policy version ({get_privacy()["version"]})', data['detail'])
        self.assertFalse(User.objects.filter(email=self.invite_email).exists())
        self.assertEqual(UserConsent.objects.count(), 0)

    def test_signed_in_accept_ignores_consent_fields(self):
        """Existing-account accepts are unchanged: consent fields ride along
        (the schema tolerates them) but no consent rows are recorded."""
        matching = UserFactory(email=self.invite_email, current_workspace=None)
        headers = {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(matching)}'}

        self.post('/api/workspaces/invitations/accept', self.accept_url_payload(), **headers)
        self.assertStatus(200)

        self.assertEqual(UserConsent.objects.filter(user=matching).count(), 0)
        self.assertTrue(WorkspaceMember.objects.filter(workspace=self.workspace, user=matching).exists())

    def test_service_rejects_missing_consent_before_account_create(self):
        """Direct-service guard: the new-account path without consent versions
        raises the domain error before any row exists."""
        with self.assertRaises(WorkspaceInvitationConsentRequiredError):
            WorkspaceInvitationService.accept(raw_token=self.raw_token, password='password-abc-123', full_name=None)
        self.assertFalse(User.objects.filter(email=self.invite_email).exists())
        self.assertIsNone(WorkspaceInvitation.objects.get(pk=self.invitation.pk).accepted_at)

    def test_service_rejects_stale_consent_version(self):
        with self.assertRaises(WorkspaceInvitationTermsVersionInvalidError) as ctx:
            WorkspaceInvitationService.accept(
                raw_token=self.raw_token,
                password='password-abc-123',
                full_name=None,
                accepted_terms_version='0.0',
                accepted_privacy_version=get_privacy()['version'],
            )
        self.assertIn(f'Must accept current Terms of Service version ({get_terms()["version"]})', ctx.exception.message)
        self.assertFalse(User.objects.filter(email=self.invite_email).exists())


class TestAcceptSignedIn(InvitationTestBase):
    """Signed-in accept: a matching account is attached without any password."""

    def setUp(self):
        super().setUp()
        self.matching_user = UserFactory(email=self.invite_email, current_workspace=None)
        self.headers = {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(self.matching_user)}'}

    def test_accept_attaches_matching_signed_in_account(self):
        data = self.post('/api/workspaces/invitations/accept', {'token': self.raw_token}, **self.headers)
        self.assertStatus(200)
        self.assertEqual(set(data), {'message'})

        self.matching_user.refresh_from_db()
        self.assertTrue(WorkspaceMember.objects.filter(workspace=self.workspace, user=self.matching_user).exists())
        self.assertIsNotNone(WorkspaceInvitation.objects.get(pk=self.invitation.pk).accepted_at)
        # Mirrors the add-member existing branch: current_workspace None -> set
        self.assertEqual(self.matching_user.current_workspace_id, self.workspace.id)

    def test_accept_wrong_signed_in_email_rejected(self):
        other = UserFactory(email='someone-else@example.com')
        headers = {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(other)}'}

        data = self.post('/api/workspaces/invitations/accept', {'token': self.raw_token}, **headers)
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_email_mismatch')
        self.assertFalse(WorkspaceMember.objects.filter(user=other).exists())
        self.assertIsNone(WorkspaceInvitation.objects.get(pk=self.invitation.pk).accepted_at)

    def test_accept_signed_in_ignores_password_field(self):
        """A signed-in accept with a password in the payload attaches the account
        and never touches the existing password."""
        self.matching_user.set_password('original-password-1')
        self.matching_user.save()

        self.post('/api/workspaces/invitations/accept', self.accept_url_payload(), **self.headers)
        self.assertStatus(200)

        self.matching_user.refresh_from_db()
        self.assertTrue(self.matching_user.check_password('original-password-1'))

    def test_accept_anonymous_without_password_prompts_signin_when_account_exists(self):
        """This class's address already has an account, so an anonymous request
        gets the sign-in guidance (the actionable error), not password_required."""
        data = self.post('/api/workspaces/invitations/accept', {'token': self.raw_token})
        self.assertStatus(400)
        self.assertEqual(data['code'], 'workspace_invitation_account_exists')


class TestAcceptRateLimit(InvitationTestBase):
    """The public accept endpoint is IP-keyed + per-address limited against the
    configured defaults (the decorators capture settings at import)."""

    def test_accept_rate_limited_at_cap(self):
        # RATE_LIMIT_INVITATION_ACCEPT defaults to 5 per 60s; every bogus token
        # lands in a fresh per-address bucket, so only the IP bucket fills.
        for i in range(5):
            self.post_accept(token=f'bogus-token-{i}')
            self.assertStatus(400)

        self.post_accept(token='bogus-token-overflow')
        self.assertStatus(429)


class TestInvitationManagement(AuthMixin, APIClientMixin, TestCase):
    """List / resend / revoke endpoints (owner or admin)."""

    def setUp(self):
        super().setUp()
        self.invitation, self.raw_token = WorkspaceInvitationService.create(
            admin_user=self.user, workspace=self.workspace, email='pending@example.com', role='member'
        )

    def test_list_pending_returns_only_pending(self):
        accepted, _t1 = WorkspaceInvitationService.create(
            admin_user=self.user, workspace=self.workspace, email='accepted@example.com', role='viewer'
        )
        accepted.accepted_at = timezone.now()
        accepted.save(update_fields=['accepted_at'])
        revoked, _t2 = WorkspaceInvitationService.create(
            admin_user=self.user, workspace=self.workspace, email='revoked@example.com', role='viewer'
        )
        WorkspaceInvitationService.revoke(self.workspace.id, revoked.id)
        expired, _t3 = WorkspaceInvitationService.create(
            admin_user=self.user, workspace=self.workspace, email='expired@example.com', role='viewer'
        )
        expired.expires_at = timezone.now() - timedelta(days=1)
        expired.save(update_fields=['expires_at'])

        data = self.get(f'/api/workspaces/{self.workspace.id}/invitations', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([row['email'] for row in data], ['pending@example.com'])
        row = data[0]
        self.assertEqual(set(row), {'id', 'workspace_id', 'email', 'role', 'invited_by_id', 'created_at', 'expires_at'})
        self.assertEqual(row['role'], 'member')
        self.assertNotIn('token_hash', row)

    def test_list_requires_admin(self):
        member = UserFactory(email='plain-member@example.com', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=member, role='member')
        headers = {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(member)}'}

        self.get(f'/api/workspaces/{self.workspace.id}/invitations', **headers)
        self.assertStatus(403)

    def test_resend_rotates_token_and_restarts_expiry(self):
        old_raw_token = self.raw_token
        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            self.post(
                f'/api/workspaces/{self.workspace.id}/invitations/{self.invitation.id}/resend',
                {},
                **self.auth_headers(),
            )
        self.assertStatus(200)
        self.assertEqual(len(callbacks), 1)
        self.assertEqual(len(mail.outbox), 1)

        body = mail.outbox[0].body
        match = re.search(INVITE_URL_PATTERN, body)
        self.assertIsNotNone(match)
        self.assertNotIn('&amp;', body)

        self.invitation.refresh_from_db()
        new_raw_token = match.group(1)
        self.assertEqual(self.invitation.token_hash, WorkspaceInvitation.hash_token(new_raw_token))
        self.assertNotEqual(self.invitation.token_hash, WorkspaceInvitation.hash_token(old_raw_token))
        self.assertGreater(self.invitation.expires_at, timezone.now())

        # Old link dead, new link consumable
        with self.assertRaises(WorkspaceInvitationInvalidError):
            WorkspaceInvitationService.accept(raw_token=old_raw_token, password='password-abc-123', full_name=None)
        result = WorkspaceInvitationService.accept(
            raw_token=new_raw_token,
            password='password-abc-123',
            full_name=None,
            accepted_terms_version=get_terms()['version'],
            accepted_privacy_version=get_privacy()['version'],
        )
        self.assertIn('user_id', result)

    def test_resend_expired_invitation_succeeds(self):
        self.invitation.expires_at = timezone.now() - timedelta(days=1)
        self.invitation.save(update_fields=['expires_at'])

        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            self.post(
                f'/api/workspaces/{self.workspace.id}/invitations/{self.invitation.id}/resend',
                {},
                **self.auth_headers(),
            )
        self.assertStatus(200)
        self.assertEqual(len(callbacks), 1)
        self.invitation.refresh_from_db()
        self.assertGreater(self.invitation.expires_at, timezone.now())

    def test_resend_accepted_invitation_fails(self):
        self.invitation.accepted_at = timezone.now()
        self.invitation.save(update_fields=['accepted_at'])

        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            self.post(
                f'/api/workspaces/{self.workspace.id}/invitations/{self.invitation.id}/resend',
                {},
                **self.auth_headers(),
            )
        self.assertStatus(400)
        data = self.response.json()
        self.assertEqual(data['code'], 'workspace_invitation_not_pending')
        self.assertEqual(len(callbacks), 0)
        self.assertEqual(len(mail.outbox), 0)

    def test_resend_unknown_invitation_returns_404(self):
        self.post(f'/api/workspaces/{self.workspace.id}/invitations/99999/resend', {}, **self.auth_headers())
        self.assertStatus(404)

    def test_revoke_stops_the_link(self):
        self.delete(f'/api/workspaces/{self.workspace.id}/invitations/{self.invitation.id}', **self.auth_headers())
        self.assertStatus(204)

        self.invitation.refresh_from_db()
        self.assertIsNotNone(self.invitation.revoked_at)
        with self.assertRaises(WorkspaceInvitationInvalidError):
            WorkspaceInvitationService.accept(raw_token=self.raw_token, password='password-abc-123', full_name=None)

    def test_revoke_accepted_invitation_fails(self):
        self.invitation.accepted_at = timezone.now()
        self.invitation.save(update_fields=['accepted_at'])

        self.delete(f'/api/workspaces/{self.workspace.id}/invitations/{self.invitation.id}', **self.auth_headers())
        self.assertStatus(400)
        data = self.response.json()
        self.assertEqual(data['code'], 'workspace_invitation_not_pending')

    def test_revoke_cross_workspace_invitation_returns_404(self):
        """A foreign workspace's invitation is indistinguishable from a missing one."""
        other_workspace = WorkspaceFactory(name='Other')
        other_admin = UserFactory()
        WorkspaceMemberFactory(workspace=other_workspace, user=other_admin, role='owner')
        other_invitation, _raw = WorkspaceInvitationService.create(
            admin_user=other_admin, workspace=other_workspace, email='elsewhere@example.com', role='viewer'
        )

        self.delete(f'/api/workspaces/{self.workspace.id}/invitations/{other_invitation.id}', **self.auth_headers())
        self.assertStatus(404)
        other_invitation.refresh_from_db()
        self.assertIsNone(other_invitation.revoked_at)


class TestServiceGuards(TestCase):
    """Direct-service guards the API layer also exercises (defense in depth)."""

    def setUp(self):
        self.workspace = WorkspaceFactory(name='Guards')
        self.admin = UserFactory()
        WorkspaceMemberFactory(workspace=self.workspace, user=self.admin, role='admin')

    def test_accept_nonexistent_workspace_via_deleted_invitation_fails(self):
        invitation, raw_token = WorkspaceInvitationService.create(
            admin_user=self.admin, workspace=self.workspace, email='vanish@example.com', role='member'
        )
        invitation.delete()
        with self.assertRaises(WorkspaceInvitationInvalidError):
            WorkspaceInvitationService.accept(raw_token=raw_token, password='password-abc-123', full_name=None)

    def test_add_member_existing_address_with_pending_invitation_still_adds(self):
        """An invitation never blocks the immediate add: the address registered
        after being invited, and an admin can add them directly."""
        existing = UserFactory(email='late@example.com')
        WorkspaceInvitationService.create(
            admin_user=self.admin, workspace=self.workspace, email='late@example.com', role='viewer'
        )

        result = WorkspaceMemberService.add_member(self.admin, self.workspace.id, add_data('late@example.com'))

        self.assertEqual(set(result), {'message'})
        # The admin's add carries its own role choice (member), not the stale invitation's
        self.assertTrue(WorkspaceMember.objects.filter(workspace=self.workspace, user=existing, role='member').exists())

    def test_add_member_already_member_fails_even_with_pending_invitation(self):
        member = UserFactory(email='dupe@example.com')
        WorkspaceMemberFactory(workspace=self.workspace, user=member, role='member')
        WorkspaceInvitationService.create(
            admin_user=self.admin, workspace=self.workspace, email='dupe@example.com', role='viewer'
        )

        with self.assertRaises(WorkspaceMemberAlreadyExistsError):
            WorkspaceMemberService.add_member(self.admin, self.workspace.id, add_data('dupe@example.com'))

    def test_add_member_limit_blocks_invitation_creation(self):
        """The member limit applies at invite time too - a full workspace invites no one."""
        from django.conf import settings

        for _ in range(settings.WORKSPACE_MAX_MEMBERS - 1):
            WorkspaceMemberFactory(workspace=self.workspace, user=UserFactory(), role='member')

        with self.assertRaises(WorkspaceMemberLimitReachedError):
            WorkspaceMemberService.add_member(self.admin, self.workspace.id, add_data('overflow@example.com'))
        self.assertEqual(WorkspaceInvitation.objects.count(), 0)

    def test_not_pending_error_on_double_revoke(self):
        invitation, _raw = WorkspaceInvitationService.create(
            admin_user=self.admin, workspace=self.workspace, email='twice@example.com', role='viewer'
        )
        WorkspaceInvitationService.revoke(self.workspace.id, invitation.id)
        with self.assertRaises(WorkspaceInvitationNotPendingError):
            WorkspaceInvitationService.revoke(self.workspace.id, invitation.id)


class TestAcceptLockOrder(TestCase):
    """accept resolves the token unlocked, then locks the WORKSPACE row before
    the invitation row - the same workspace-first order add_member and
    delete_workspace take, so concurrent transactions can never acquire these
    two locks in opposite orders (deadlock-freedom is the contract, not an
    implementation detail)."""

    def setUp(self):
        self.workspace = WorkspaceFactory(name='Lock Order')
        self.admin = UserFactory()
        WorkspaceMemberFactory(workspace=self.workspace, user=self.admin, role='admin')
        self.invitation, self.raw_token = WorkspaceInvitationService.create(
            admin_user=self.admin, workspace=self.workspace, email='ordered@example.com', role='member'
        )

    def test_accept_resolves_unlocked_then_locks_workspace_before_invitation(self):
        with CaptureQueriesContext(connection) as ctx:
            WorkspaceInvitationService.accept(
                raw_token=self.raw_token,
                password='password-abc-123',
                full_name=None,
                accepted_terms_version=get_terms()['version'],
                accepted_privacy_version=get_privacy()['version'],
            )

        queries = [q['sql'] for q in ctx.captured_queries]
        workspace_locks = [i for i, sql in enumerate(queries) if '"workspaces"' in sql and 'FOR UPDATE' in sql]
        invitation_locks = [
            i for i, sql in enumerate(queries) if '"workspace_invitations"' in sql and 'FOR UPDATE' in sql
        ]
        first_invitation_read = next(sql for sql in queries if '"workspace_invitations"' in sql)

        # Phase 1 reads the token with a plain SELECT; the two FOR UPDATE
        # reads follow in workspace -> invitation order.
        self.assertNotIn('FOR UPDATE', first_invitation_read)
        self.assertEqual(len(workspace_locks), 1)
        self.assertEqual(len(invitation_locks), 1)
        self.assertLess(workspace_locks[0], invitation_locks[0])
