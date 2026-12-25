"""The user's own calendar day, and the range a typed date must fall in."""

from datetime import UTC, date, datetime
from unittest import mock

from django.test import SimpleTestCase, TestCase
from django.utils import timezone
from pydantic import BaseModel, ValidationError

from accounts.factories import AccountFactory
from common.dates import MAX_YEARS_AHEAD, RecordDate
from common.tests.mixins import APIClientMixin, AuthMixin
from notifications.models import NotificationSettings
from planned_transactions.factories import PlannedTransactionFactory


class Dated(BaseModel):
    day: RecordDate


class TestRecordDate(SimpleTestCase):
    def test_accepts_the_range(self):
        last = timezone.localdate().year + MAX_YEARS_AHEAD
        for value in ('1970-01-01', timezone.localdate().isoformat(), f'{last}-12-31'):
            self.assertEqual(Dated(day=value).day.isoformat(), value)

    def test_rejects_a_mistyped_year(self):
        for value in ('0026-12-24', '1969-12-31', '2206-12-24', '9999-12-31'):
            with self.assertRaises(ValidationError):
                Dated(day=value)


class TestUserToday(AuthMixin, APIClientMixin, TestCase):
    """22:30 UTC on 24 December is already 25 December in Warsaw."""

    def setUp(self):
        super().setUp()
        self.addCleanup(timezone.deactivate)
        account = AccountFactory(workspace=self.workspace)
        self.planned = PlannedTransactionFactory(
            workspace=self.workspace, account=account, planned_date=date(2026, 12, 25), status='pending'
        )
        self.late_evening = datetime(2026, 12, 24, 23, 30, tzinfo=UTC)

    def _pay(self):
        headers = self.auth_headers()
        with mock.patch('django.utils.timezone.now', return_value=self.late_evening):
            return self.post(f'/api/planned-transactions/{self.planned.id}/execute', {}, **headers)

    def test_today_follows_the_users_time_zone(self):
        NotificationSettings.objects.create(user=self.user, timezone='Europe/Warsaw')
        self.assertEqual(self._pay()['payment_date'], '2026-12-25')

    def test_without_a_time_zone_today_is_utc(self):
        self.assertEqual(self._pay()['payment_date'], '2026-12-24')

    def test_one_request_does_not_leave_its_zone_to_the_next(self):
        NotificationSettings.objects.create(user=self.user, timezone='Europe/Warsaw')
        self.get('/api/accounts', **self.auth_headers())
        NotificationSettings.objects.all().delete()
        self.get('/api/accounts', **self.auth_headers())
        self.assertEqual(str(timezone.get_current_timezone()), 'UTC')
