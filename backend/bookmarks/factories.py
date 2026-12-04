"""Factory Boy factories for the bookmarks app."""

import factory
from factory.django import DjangoModelFactory

from bookmarks.models import Bookmark, BookmarkKind


class BookmarkFactory(DjangoModelFactory):
    """Bookmark factory.

    Budget-kind by default, with the budget and workspace derived via the
    budget factory's own workspace. List-kind rows (transactions/planned/
    transfers) pass budget=None together with currency_code=None AND an
    explicit workspace (the workspace LazyAttribute cannot derive from a
    None budget): BookmarkFactory(kind='transactions', budget=None,
    currency_code=None, workspace=self.workspace, user=self.user,
    params={'account': '5'}). Account-kind rows pass budget=None,
    currency_code=None AND account=<Account> plus an explicit workspace:
    BookmarkFactory(kind='account', budget=None, currency_code=None,
    account=account, workspace=account.workspace).

    params is left undeclared on purpose: the model field default (dict)
    supplies {} - matching the recorded rule that target-kind bookmarks
    carry an empty params object.
    """

    class Meta:
        model = Bookmark

    user = factory.SubFactory('common.tests.factories.UserFactory')
    budget = factory.SubFactory('budgeting.factories.BudgetFactory')
    workspace = factory.LazyAttribute(lambda obj: obj.budget.workspace)
    kind = BookmarkKind.BUDGET
    name = factory.Sequence(lambda n: f'Bookmark {n}')
    icon = 'bookmark'
    color = 'neutral'
    position = 0
    is_pinned = True
    currency_code = 'USD'
    created_by = factory.SubFactory('common.tests.factories.UserFactory')
    updated_by = factory.SubFactory('common.tests.factories.UserFactory')
