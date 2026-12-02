"""Custom exceptions for transactions app."""

from django.utils.translation import gettext_lazy

from common.exceptions import NotFoundError, ServiceError, ValidationError


class TransactionNotFoundError(NotFoundError):
    default_message = gettext_lazy('Transaction not found')
    default_code = 'not_found'


class TransactionCategoryNotFoundError(ValidationError):
    default_message = gettext_lazy('Category not found, archived, or not in this workspace')
    default_code = 'category_not_found'


class TransactionTagNotFoundError(ValidationError):
    default_message = gettext_lazy('Tag not found in this workspace')
    default_code = 'tag_not_found'


class TagNotFoundError(NotFoundError):
    default_message = gettext_lazy('Tag not found')
    default_code = 'not_found'


class TagDuplicateNameError(ValidationError):
    default_message = gettext_lazy('A tag with this name already exists')
    default_code = 'duplicate_name'


class TransactionItemCategoryWithoutTransactionError(ValidationError):
    default_message = gettext_lazy('Items can only carry categories when the transaction has a category')
    default_code = 'item_category_without_transaction'


class TransactionItemCategoryBudgetError(ValidationError):
    default_message = gettext_lazy('Item categories must belong to the same budget as the transaction category')
    default_code = 'item_category_budget_mismatch'


class TransactionItemsOverSumError(ValidationError):
    default_code = 'items_over_sum'

    def __init__(self, items_total, amount):
        super().__init__(
            gettext_lazy('Items total %(items)s exceeds the transaction amount %(amount)s')
            % {'items': items_total, 'amount': amount}
        )


class TransactionAccountArchivedError(ValidationError):
    default_message = gettext_lazy('Account is archived and cannot receive new transactions')
    default_code = 'account_archived'


class TransactionAmountInvalidError(ValidationError):
    default_message = gettext_lazy('Amount must be positive (income/expense) or a non-zero delta (adjustment)')
    default_code = 'amount_invalid'


class TransactionAdjustmentCategoryError(ValidationError):
    default_message = gettext_lazy('Adjustments cannot have a category')
    default_code = 'adjustment_category'


class TransactionAdjustmentAccountError(ValidationError):
    default_message = gettext_lazy('Adjustments require an account')
    default_code = 'adjustment_account_required'


class TransactionCurrencyRequiredError(ValidationError):
    default_message = gettext_lazy('Transactions without an account require an explicit currency_code')
    default_code = 'currency_required'


class TransactionCurrencyMismatchError(ValidationError):
    default_message = gettext_lazy('currency_code does not match the account currency')
    default_code = 'currency_mismatch'


class TransactionOriginalCurrencyError(ValidationError):
    default_code = 'original_currency_invalid'

    def __init__(self, message: str = gettext_lazy('Original currency is unknown or equals the transaction currency')):
        super().__init__(message)


class TransactionOriginalAccountError(ValidationError):
    default_message = gettext_lazy('Original-currency account not found, archived, or not in this workspace')
    default_code = 'original_account_invalid'


class TransactionOriginalAccountCurrencyError(ValidationError):
    default_message = gettext_lazy('Original-currency account must hold the facet currency')
    default_code = 'original_account_currency_mismatch'


class TransactionAutoManagedError(ValidationError):
    default_message = gettext_lazy('This adjustment is managed by its transaction; edit the transaction instead')
    default_code = 'transaction_auto_managed'


class TransactionBulkAccountError(ValidationError):
    default_message = gettext_lazy('All transactions and the target account must belong to the workspace')
    default_code = 'bulk_account_invalid'


class TransactionBulkCurrencyError(ValidationError):
    default_message = gettext_lazy('Target account currency must match the currency of every moved transaction')
    default_code = 'bulk_currency_mismatch'


class TransactionBulkManagedError(ValidationError):
    default_message = gettext_lazy(
        'Selected transactions include auto-generated adjustments; move the source transaction instead'
    )
    default_code = 'bulk_auto_managed'


class TransactionImportError(ValidationError):
    def __init__(self, message: str):
        super().__init__(message, code='import_error')


class AttachmentNotFoundError(NotFoundError):
    default_message = gettext_lazy('Attachment not found')
    default_code = 'not_found'


class AttachmentTypeError(ValidationError):
    default_message = gettext_lazy('Unsupported file type — allowed: JPEG, PNG, HEIC, WebP, PDF')
    default_code = 'unsupported_media_type'


class AttachmentStorageUnavailableError(ServiceError):
    http_status = 503
    default_message = gettext_lazy('File storage is not configured')
    default_code = 'storage_unavailable'


class AttachmentFileMissingError(NotFoundError):
    default_message = gettext_lazy('The stored file is no longer available')
    default_code = 'file_missing'


class ReceiptNotFoundError(NotFoundError):
    default_message = gettext_lazy('Receipt not found')
    default_code = 'not_found'
