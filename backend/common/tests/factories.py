"""Factory Boy factories for testing."""

import factory
from factory.django import DjangoModelFactory

from users.models import User


class UserFactory(DjangoModelFactory):
    class Meta:
        model = User

    # Sequence, not Faker: Faker's en_US email pool is small enough that
    # collisions happen within a single run (49 duplicates in 5000 draws),
    # and users.email is unique - the v0.6.3 release CI failed on it.
    email = factory.Sequence(lambda n: f'user{n + 1}@example.com')
    full_name = factory.Faker('name')
    current_workspace = factory.SubFactory('workspaces.factories.WorkspaceFactory')
