"""Celery tasks for the categories app."""

from celery import shared_task

from categories.services import CategoryService


@shared_task
def cleanup_category_merges() -> int:
    """Delete merge-undo records past the 24-hour window (all workspaces).

    Transport layer only: the delete delegates to CategoryService - tasks
    never run ORM writes directly. Idempotent by construction (a rerun
    deletes nothing), so no retry semantics.
    """
    return CategoryService.cleanup_expired_merges()
