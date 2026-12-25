"""Shared service helpers used across multiple Django apps."""

import logging

from django.db import transaction as db_transaction

logger = logging.getLogger(__name__)


def _delete_workspace_storage_objects(keys: list[str]) -> None:
    """Post-commit storage sweep of a workspace deletion: log failures, never raise.

    Runs via transaction.on_commit, once the deleting transaction has
    committed and the rows are gone. A storage failure at that point cannot
    fail the caller's already-successful operation - it is logged for
    reconciliation instead.
    """
    from transactions.attachments import AttachmentService

    try:
        AttachmentService.delete_storage_objects(keys)
    except Exception:
        logger.exception('Post-commit storage sweep failed for %d stored object(s)', len(keys))


def delete_workspace_financial_records(workspace_id: int) -> None:
    """Delete all of a workspace's domain records in dependency order.

    Order matters due to PROTECT FKs (transactions/planned/recurring rules/
    transfers protect accounts; accounts and category budgets protect catalog
    currencies).
    Global catalog currencies survive; workspace-custom currency rows are
    deleted here after their enablements and referencing records are gone -
    otherwise WorkspaceCurrency.currency (PROTECT) would block the cascade.

    The stored objects (attachment files and the photos open receipts still
    own) are deleted only AFTER the caller's transaction commits: their keys
    are collected here, while the rows still exist, and the deletion is
    registered with transaction.on_commit. Deleting them inside the
    transaction let an abort (e.g. a deadlock against a receipts confirm)
    roll the rows back after the objects were gone - a retry found no files.

    The sweep's guarantee is exactly that: every object whose key the
    collection SELECTs listed is removed once the caller's transaction
    commits. The mid-sweep orphan window stays open: no rows are locked,
    so a receipt confirm or upload committing between the key collection
    and the row DELETEs leaves a stored object whose row was deleted but
    whose key was never collected. Locking the open receipts could close
    the confirm half of that window, but an in-flight upload cannot be
    locked at all, so such residue is only findable by storage
    reconciliation.

    Every caller (workspace delete, account delete, account reset) holds an
    atomic block, so the sweep always fires at that block's commit; called
    outside any atomic block, on_commit fires it at once, which is the right
    behavior for a caller with nothing to roll back.
    """
    from accounts.models import Account
    from budgeting.models import Budget, CategoryBudget
    from categories.models import Category
    from currencies.models import Currency, WorkspaceCurrency
    from planned_transactions.models import PlannedTransaction, RecurringTransaction
    from transactions.attachments import AttachmentService
    from transactions.models import Transaction
    from transactions.receipts import ReceiptService
    from transfers.models import Transfer

    # Collect the keys while the rows they belong to still exist: attachment
    # files, plus the files open receipts still own. A saved receipt handed
    # its file to its transaction's attachment, so its blanked key owns
    # nothing - the attachment sweep already carries that key.
    keys = AttachmentService.storage_keys_for_transactions(Transaction.objects.for_workspace(workspace_id))
    keys += ReceiptService.storage_keys_for_workspace(workspace_id)

    Transfer.objects.for_workspace(workspace_id).delete()
    Transaction.objects.for_workspace(workspace_id).delete()
    PlannedTransaction.objects.for_workspace(workspace_id).delete()
    # Recurring rules PROTECT accounts like the planned rows above; their
    # materialized rows carry `recurring` as SET_NULL, so either row-first
    # order is FK-safe - this one keeps the two row-generators adjacent.
    RecurringTransaction.objects.for_workspace(workspace_id).delete()
    CategoryBudget.objects.for_workspace(workspace_id).delete()
    Category.objects.for_workspace(workspace_id).delete()
    Budget.objects.for_workspace(workspace_id).delete()  # cascades its periods
    Account.objects.for_workspace(workspace_id).delete()
    # Currency enablements, then workspace-custom currency rows.
    WorkspaceCurrency.objects.filter(workspace_id=workspace_id).delete()
    Currency.objects.filter(workspace_id=workspace_id).delete()

    # The objects die once this transaction commits; a rollback (the deadlock
    # abort above) discards the callback and leaves every object in place.
    db_transaction.on_commit(lambda: _delete_workspace_storage_objects(keys))
