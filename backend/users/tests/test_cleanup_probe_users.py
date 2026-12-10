"""Tests for the cleanup_probe_users management command.

Covers the sweep contract: probe users and their workspaces go through the
normal deletion path (financial rows included, no notification email), the
seeded QA user and non-probe users survive, owners of shared workspaces are
skipped with a report line while the rest of the sweep continues, --dry-run
lists without deleting, and the command refuses to run when DEBUG is False.

Django forces settings.DEBUG to False during tests regardless of the
configured value, so the harness pins DEBUG=True explicitly (the guard
reads it at call time); only the guard tests override it back to False.
"""

from io import StringIO

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings

from accounts.factories import AccountFactory
from common.tests.factories import UserFactory
from transactions.factories import TransactionFactory
from transactions.models import Transaction
from users.management.commands.cleanup_probe_users import PROBE_EMAIL_SUFFIX
from users.management.commands.seed_qa_user import DEFAULT_QA_EMAIL
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import Workspace, WorkspaceMember

User = get_user_model()


def probe_email(n: int) -> str:
    """Deterministic probe address for the n-th fake crashed harness run."""
    return f'user{n}{PROBE_EMAIL_SUFFIX}'


@override_settings(DEBUG=True)
class ProbeCleanupCommandTestCase(TestCase):
    """Shared harness: run the command, capture output, build probe users.

    Not named Test* on purpose: it holds no test methods, and pytest's
    default class collection would otherwise pick it up empty.

    DEBUG=True is pinned because Django's test environment forces
    settings.DEBUG=False regardless of the configured/env value; without
    the pin, every default-path run would trip the command's guard.
    """

    def run_command(self, **kwargs) -> str:
        out = StringIO()
        call_command('cleanup_probe_users', stdout=out, **kwargs)
        return out.getvalue()

    def make_probe_owner(self, email: str, workspace_name: str):
        """A probe user owning a solo workspace (owner membership included)."""
        user = UserFactory(email=email, current_workspace=None)
        workspace = WorkspaceFactory(name=workspace_name, owner=user)
        WorkspaceMemberFactory(workspace=workspace, user=user, role='owner')
        return user, workspace


class TestCleanupProbeUsersDeletion(ProbeCleanupCommandTestCase):
    """The real run: probe users and their workspaces go, nothing else does."""

    def test_deletes_probe_user_with_workspace_and_data(self):
        probe, workspace = self.make_probe_owner(probe_email(1), 'Probe WS')
        account = AccountFactory(workspace=workspace, name='Main')
        TransactionFactory(account=account, workspace=workspace, description='Probe transaction row')

        output = self.run_command()

        self.assertFalse(User.objects.filter(email=probe_email(1)).exists())
        self.assertFalse(Workspace.objects.filter(id=workspace.id).exists())
        # The financial-record sweep ran (PROTECT-safe order), not just row cascades.
        self.assertFalse(Transaction.objects.filter(description='Probe transaction row').exists())
        self.assertIn(f'deleted: {probe_email(1)}', output)
        # The command deletes through the core without the notification email.
        self.assertEqual(len(mail.outbox), 0)

    def test_qa_user_and_non_probe_users_survive(self):
        # The QA email does not carry the probe suffix, so the pattern filter
        # alone would spare it; the explicit DEFAULT_QA_EMAIL exclusion is the
        # safety net for a QA identity re-seeded onto an @owlgarth.test
        # address. This test pins the observable contract: the seeded QA user
        # and every non-probe user always survive the sweep.
        qa, qa_workspace = self.make_probe_owner(DEFAULT_QA_EMAIL, 'QA Workspace')
        keeper = UserFactory(email='keeper@example.com', current_workspace=None)
        keeper_workspace = WorkspaceFactory(name='Keeper WS', owner=keeper)
        WorkspaceMemberFactory(workspace=keeper_workspace, user=keeper, role='owner')

        self.run_command()

        self.assertTrue(User.objects.filter(email=DEFAULT_QA_EMAIL).exists())
        self.assertTrue(Workspace.objects.filter(id=qa_workspace.id).exists())
        self.assertTrue(User.objects.filter(email='keeper@example.com').exists())
        self.assertTrue(Workspace.objects.filter(id=keeper_workspace.id).exists())
        self.assertEqual(User.objects.count(), 2)


class TestCleanupProbeUsersSkipShared(ProbeCleanupCommandTestCase):
    """A probe user whose owned workspace has other members is skipped, not aborted on."""

    def test_skips_shared_workspace_owner_and_deletes_solo_probe(self):
        shared_owner, shared_workspace = self.make_probe_owner(probe_email(1), 'Shared Probe WS')
        teammate = UserFactory(email='teammate@example.com', current_workspace=None)
        WorkspaceMemberFactory(workspace=shared_workspace, user=teammate, role='member')
        solo, _ = self.make_probe_owner(probe_email(2), 'Solo Probe WS')

        output = self.run_command()

        # The shared-workspace owner stays, with workspace and teammate intact.
        self.assertTrue(User.objects.filter(email=probe_email(1)).exists())
        self.assertTrue(Workspace.objects.filter(id=shared_workspace.id).exists())
        self.assertTrue(User.objects.filter(email='teammate@example.com').exists())
        # The skip is a report line; the rest of the sweep still ran.
        self.assertFalse(User.objects.filter(email=probe_email(2)).exists())
        self.assertIn('skipped', output)
        self.assertIn('Shared Probe WS', output)
        self.assertIn(f'deleted: {probe_email(2)}', output)
        self.assertEqual(len(mail.outbox), 0)

    def test_probe_membership_in_others_workspace_is_removed(self):
        owner = UserFactory(email='owner@example.com', current_workspace=None)
        other_workspace = WorkspaceFactory(name='Owner WS', owner=owner)
        WorkspaceMemberFactory(workspace=other_workspace, user=owner, role='owner')
        probe = UserFactory(email=probe_email(1), current_workspace=None)
        WorkspaceMemberFactory(workspace=other_workspace, user=probe, role='member')

        self.run_command()

        self.assertFalse(User.objects.filter(email=probe_email(1)).exists())
        # The non-owned workspace and its owner are untouched; only the
        # probe's membership row goes.
        self.assertTrue(Workspace.objects.filter(id=other_workspace.id).exists())
        self.assertTrue(User.objects.filter(email='owner@example.com').exists())
        self.assertFalse(WorkspaceMember.objects.filter(user=probe).exists())
        self.assertTrue(WorkspaceMember.objects.filter(user=owner).exists())


class TestCleanupProbeUsersDryRun(ProbeCleanupCommandTestCase):
    """--dry-run lists the matches and deletes nothing."""

    def test_dry_run_lists_matches_and_deletes_nothing(self):
        first, _ = self.make_probe_owner(probe_email(1), 'Probe One')
        second, _ = self.make_probe_owner(probe_email(2), 'Probe Two')

        output = self.run_command(dry_run=True)

        self.assertTrue(User.objects.filter(email=probe_email(1)).exists())
        self.assertTrue(User.objects.filter(email=probe_email(2)).exists())
        self.assertIn('2 probe user(s) matched:', output)
        self.assertIn(probe_email(1), output)
        self.assertIn(probe_email(2), output)
        self.assertIn('Dry run - nothing deleted', output)
        self.assertEqual(len(mail.outbox), 0)


class TestCleanupProbeUsersGuard(ProbeCleanupCommandTestCase):
    """Known-address mass deletion is refused on a non-DEBUG stack."""

    @override_settings(DEBUG=False)
    def test_refuses_when_debug_false(self):
        probe, _ = self.make_probe_owner(probe_email(1), 'Probe WS')

        with self.assertRaises(CommandError) as ctx:
            self.run_command()

        self.assertIn('DEBUG', str(ctx.exception))
        # The guard fires before any write.
        self.assertTrue(User.objects.filter(email=probe_email(1)).exists())
        self.assertTrue(Workspace.objects.filter(name='Probe WS').exists())


class TestCleanupProbeUsersNoMatches(ProbeCleanupCommandTestCase):
    """A database with no probe leftovers is a clean no-op."""

    def test_reports_no_probe_users(self):
        UserFactory(email='plain@example.com', current_workspace=None)

        output = self.run_command()

        self.assertIn('No probe users found', output)
        self.assertEqual(User.objects.count(), 1)
