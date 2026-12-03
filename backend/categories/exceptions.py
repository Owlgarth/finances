"""Custom exceptions for categories app."""

from django.utils.translation import gettext_lazy

from common.exceptions import NotFoundError, ValidationError


class CategoryNotFoundError(NotFoundError):
    default_message = gettext_lazy('Category not found')
    default_code = 'not_found'


class CategoryDuplicateNameError(ValidationError):
    """A case-insensitive name clash inside a budget. The raise site supplies the message.

    The message names the attempted category and the budget, so it is built
    with runtime gettext where the clash is detected
    (``CategoryService._check_ci_duplicate``). Raised bare, this falls back
    to the generic validation message.
    """

    default_code = 'duplicate_name'


class CategoryMergeSelfError(ValidationError):
    default_message = gettext_lazy('A category cannot be merged into itself.')
    default_code = 'merge_self'


class CategoryMergeNotFoundError(NotFoundError):
    default_message = gettext_lazy('Merge record not found')
    default_code = 'merge_not_found'


class CategoryMergeExpiredError(ValidationError):
    default_message = gettext_lazy('This merge can no longer be undone: the 24-hour undo window has passed.')
    default_code = 'merge_undo_expired'
