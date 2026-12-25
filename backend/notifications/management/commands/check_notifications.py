"""Run the reminder check now, without Celery beat (development and tests)."""

from django.core.management.base import BaseCommand

from notifications.services import NotificationService


class Command(BaseCommand):
    help = 'Create every reminder that is due, for all users, in this process.'

    def handle(self, *args, **options):
        created = sum(NotificationService.check_user(user_id) for user_id in NotificationService.user_ids_to_check())
        self.stdout.write(f'{created} new reminder(s).')
