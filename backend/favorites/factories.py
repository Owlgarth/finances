"""Factory Boy factories for the favorites app."""

import factory
from factory.django import DjangoModelFactory

from favorites.models import FavoriteType, TransactionFavorite


class TransactionFavoriteFactory(DjangoModelFactory):
    """TransactionFavorite factory.

    Reference-less by default (account=None, category=None), so the
    workspace is its own SubFactory - it cannot derive from a None account.
    Tests that pass an account/category pass workspace explicitly too.
    """

    class Meta:
        model = TransactionFavorite

    user = factory.SubFactory('common.tests.factories.UserFactory')
    workspace = factory.SubFactory('workspaces.factories.WorkspaceFactory')
    name = factory.Sequence(lambda n: f'Favorite {n}')
    type = FavoriteType.EXPENSE
    description = 'Coffee'
    amount = None
    account = None
    category = None
    note = None
    position = 0
    created_by = factory.SubFactory('common.tests.factories.UserFactory')
    updated_by = factory.SubFactory('common.tests.factories.UserFactory')
