"""Factory Boy factories for the notifications app."""

import factory
from django.utils import timezone
from factory.django import DjangoModelFactory

from notifications.models import Notification
from notifications.rules import NotificationKind


class NotificationFactory(DjangoModelFactory):
    class Meta:
        model = Notification

    user = factory.SubFactory('common.tests.factories.UserFactory')
    workspace = factory.SubFactory('workspaces.factories.WorkspaceFactory')
    kind = NotificationKind.LOW_BALANCE
    dedup_key = factory.Sequence(lambda n: f'low_balance:{n}')
    event_date = factory.LazyFunction(lambda: timezone.now().date())
    data = factory.LazyFunction(lambda: {'name': 'Main', 'amount': '10.00', 'currency_code': 'PLN', 'account_id': 1})
