"""Celery tasks for reminders. Transport only: the work is in NotificationService."""

from celery import shared_task
from django.utils import timezone

from notifications.services import NotificationService


@shared_task(bind=True, autoretry_for=(Exception,), max_retries=3, retry_backoff=True)
def send_notifications(self) -> int:
    """Queue one check per user, so a failure for one never holds up the others."""
    NotificationService.sweep(timezone.now())
    user_ids = NotificationService.user_ids_to_check()
    for user_id in user_ids:
        check_user_notifications.delay(user_id)
    return len(user_ids)


@shared_task(bind=True, autoretry_for=(Exception,), max_retries=3, retry_backoff=True)
def check_user_notifications(self, user_id: int) -> int:
    """Create the reminders that are due for one user."""
    return NotificationService.check_user(user_id)
