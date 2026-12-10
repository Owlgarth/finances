"""Delete probe-created users left behind by crashed probe-harness runs.

Probe harnesses seed a user with an ``@owlgarth.test`` address and tear it
down with ``DELETE /api/users/me`` on success - a run that crashes before
teardown leaves the user and its workspace in the shared dev database
forever. This command routes every matching user through the same deletion
core ``UserService.delete_account`` uses (blocking-workspace check,
workspace cascade with all financial records, membership/bookmark/
favorite/settings/2FA/preferences cleanup, user delete) but skips the
password check the command cannot perform and the notification email a
synthetic address has no use for. Users whose owned workspace still has
other members - the blocking condition - are reported and skipped, not
aborted on. The seeded QA user is excluded by the seed command's own
constant, so a QA identity re-seeded onto an ``@owlgarth.test`` address can
never be swept. Refuses to run when ``settings.DEBUG`` is False.
"""

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError

from users.exceptions import UserDeletionBlockedError
from users.management.commands.seed_qa_user import DEFAULT_QA_EMAIL
from users.services import UserService

PROBE_EMAIL_SUFFIX = '@owlgarth.test'

User = get_user_model()


class Command(BaseCommand):
    help = (
        'Delete probe-created users (emails ending in @owlgarth.test) left '
        'behind by crashed probe runs, via the normal account deletion path'
    )

    def add_arguments(self, parser):
        parser.add_argument(
            '--dry-run',
            action='store_true',
            help='List the probe users that match without deleting anything',
        )

    def handle(self, *args, **options):
        if not settings.DEBUG:
            raise CommandError(
                'Refusing to delete probe users while DEBUG is False - '
                'mass-deleting users by email pattern is a development-only operation.'
            )

        # Emails are stored lowercase, so the lowercase suffix matches exactly.
        probe_users = list(
            User.objects.filter(email__endswith=PROBE_EMAIL_SUFFIX).exclude(email=DEFAULT_QA_EMAIL).order_by('id')
        )

        if not probe_users:
            self.stdout.write(self.style.SUCCESS('No probe users found - nothing to clean up.'))
            return

        if options['dry_run']:
            self.stdout.write(f'{len(probe_users)} probe user(s) matched:')
            for user in probe_users:
                self.stdout.write(f'  {user.email}')
            self.stdout.write('Dry run - nothing deleted. Re-run without --dry-run to delete.')
            return

        deleted = 0
        skipped = 0
        for user in probe_users:
            try:
                result = UserService._delete_account_core(user)
            except UserDeletionBlockedError as exc:
                skipped += 1
                self.stdout.write(self.style.WARNING(f'  skipped: {user.email} ({exc.message})'))
                continue
            deleted += 1
            workspace_count = len(result['deleted_workspaces'])
            self.stdout.write(f'  deleted: {user.email} ({workspace_count} workspace(s))')

        self.stdout.write(self.style.SUCCESS(f'Done: {deleted} deleted, {skipped} skipped.'))
