"""Custom exceptions for favorites app."""

from django.utils.translation import gettext_lazy

from common.exceptions import NotFoundError, ValidationError


class FavoriteNotFoundError(NotFoundError):
    default_message = gettext_lazy('Favorite not found')
    default_code = 'not_found'


class FavoriteDuplicateNameError(ValidationError):
    default_message = gettext_lazy('A favorite with this name already exists')
    default_code = 'duplicate_name'


class FavoriteAccountNotFoundError(NotFoundError):
    """The favorite's account FK is a resource reference - a missing, foreign
    or archived account is a 404 (the bookmark budget-lookup precedent),
    not a 400."""

    default_message = gettext_lazy('Account not found in this workspace')
    default_code = 'account_not_found'


class FavoriteCategoryNotFoundError(NotFoundError):
    """The favorite's category FK is a resource reference - a missing,
    foreign or archived category is a 404, not a 400."""

    default_message = gettext_lazy('Category not found in this workspace')
    default_code = 'category_not_found'
