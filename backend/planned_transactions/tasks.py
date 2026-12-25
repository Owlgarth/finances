"""Celery tasks for the planned_transactions app."""

from celery import shared_task
from django.utils import timezone

from planned_transactions.services import RecurringTransactionService


@shared_task(bind=True, autoretry_for=(Exception,), max_retries=3, retry_backoff=True)
def generate_recurring_transactions(self) -> int:
    """Materialize due planned transactions for every active recurring rule (all workspaces).

    Transport layer only: all DB work delegates to
    RecurringTransactionService.generate_due - tasks never create records
    directly (case file 2026-05-21). The service is idempotent (pointer +
    partial unique constraint on (recurring, planned_date)), so an autoretry
    after a partial pass re-processes rules as no-ops.
    """
    return RecurringTransactionService.generate_due(timezone.localdate())
