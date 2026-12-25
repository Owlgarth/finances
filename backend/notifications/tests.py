"""Tests for reminders: when they fire, who gets them, and the settings behind them."""

from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from unittest import mock

from django.core import mail
from django.test import TestCase, override_settings

from accounts.factories import AccountFactory
from budgeting.factories import BudgetFactory, PeriodFactory
from budgeting.models import CategoryBudget
from categories.factories import CategoryFactory
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from notifications.factories import NotificationFactory
from notifications.models import Notification, NotificationSettings
from notifications.rules import default_rules
from notifications.services import KEEP_DAYS, NotificationService
from notifications.tasks import check_user_notifications, send_notifications
from planned_transactions.factories import PlannedTransactionFactory
from transactions.factories import TransactionFactory, TransactionItemFactory
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory

DUE = date(2026, 7, 10)


def at(day: date, hour: int = 9, minute: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=UTC)


class NotificationTestCase(AuthMixin, APIClientMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.user.email_verified = True
        self.user.save(update_fields=['email_verified'])
        self.account = AccountFactory(workspace=self.workspace, name='Main', opening_balance=Decimal('10000.00'))

    def _planned(self, planned_date=DUE, **kwargs):
        kwargs.setdefault('account', self.account)
        kwargs.setdefault('name', 'Rent')
        kwargs.setdefault('amount', Decimal('2500.00'))
        return PlannedTransactionFactory(
            workspace=self.workspace, planned_date=planned_date, status='pending', **kwargs
        )

    def _settings(self, **kwargs) -> NotificationSettings:
        """Every kind off except the ones a test passes in `rules`."""
        rules = {kind: {**rule, 'in_app': False, 'email': False} for kind, rule in default_rules().items()}
        for kind, rule in kwargs.pop('rules', {}).items():
            rules[kind] = {'in_app': True, 'email': False, **rule}
        return NotificationSettings.objects.create(user=self.user, rules=rules, **kwargs)

    def _check(self, now) -> list[Notification]:
        before = set(Notification.objects.values_list('id', flat=True))
        NotificationService.check_user(self.user.id, now)
        return list(Notification.objects.exclude(id__in=before).order_by('id'))


class PlannedReminderTests(NotificationTestCase):
    def test_default_settings_remind_three_days_one_day_and_on_the_day(self):
        self._planned()

        fired = []
        for day in range(-5, 1):
            for hour in (8, 9, 10):
                fired += [(day, hour)] * len(self._check(at(DUE + timedelta(days=day), hour)))

        self.assertEqual(fired, [(-3, 9), (-1, 9), (0, 9)])

    def test_steps_count_hours_back_from_the_reminder_time(self):
        self._planned()
        self._settings(remind_at=time(18, 30), rules={'payment_due': {'steps': [2]}})

        self.assertEqual(self._check(at(DUE, 16, 29)), [])
        self.assertEqual(len(self._check(at(DUE, 16, 30))), 1)

    def test_the_reminder_time_is_the_users_own(self):
        self._planned()
        self._settings(timezone='America/New_York', rules={'payment_due': {'steps': [0]}})

        self.assertEqual(self._check(at(DUE, 12, 59)), [])
        self.assertEqual(len(self._check(at(DUE, 13, 0))), 1)

    def test_a_clock_change_does_not_move_the_hours(self):
        # Warsaw moves its clocks forward on 29 March 2026: 24 hours before
        # 09:00 on that day (07:00 UTC) is 08:00 the day before (07:00 UTC).
        self._planned(planned_date=date(2026, 3, 29))
        self._settings(timezone='Europe/Warsaw', rules={'payment_due': {'steps': [24]}})

        self.assertEqual(self._check(at(date(2026, 3, 28), 6, 59)), [])
        self.assertEqual(len(self._check(at(date(2026, 3, 28), 7, 0))), 1)

    def test_a_payment_added_late_gets_only_the_nearest_reminder(self):
        self._planned()

        self.assertEqual(len(self._check(at(DUE - timedelta(days=1), 12))), 1)

    def test_a_repeated_check_creates_nothing_new(self):
        self._planned()
        now = at(DUE)

        self.assertEqual(len(self._check(now)), 1)
        self.assertEqual(self._check(now), [])

    def test_a_moved_payment_reminds_again(self):
        planned = self._planned()
        self._check(at(DUE))
        planned.planned_date = DUE + timedelta(days=30)
        planned.save()

        self.assertEqual(len(self._check(at(DUE + timedelta(days=30)))), 1)

    def test_paid_and_skipped_payments_stay_silent(self):
        for status in ('done', 'cancelled'):
            planned = self._planned()
            planned.status = status
            planned.save()

        self.assertEqual(self._check(at(DUE)), [])

    def test_overdue_reminds_after_a_day_and_after_a_week(self):
        self._planned()
        self._settings(rules={'overdue': {'steps': [24, 168]}})

        fired = [day for day in range(0, 10) if self._check(at(DUE + timedelta(days=day)))]

        self.assertEqual(fired, [1, 7])

    def test_a_long_forgotten_payment_stays_silent(self):
        self._planned()

        self.assertEqual(self._check(at(DUE + timedelta(days=61))), [])

    def test_income_has_its_own_rule_that_starts_switched_off(self):
        self._planned(type='income', name='Salary')
        self.assertEqual(self._check(at(DUE)), [])

        self._settings(rules={'income_due': {'steps': [0]}})
        self.assertEqual([row.kind for row in self._check(at(DUE))], ['income_due'])

    def test_a_muted_workspace_stays_silent(self):
        self._planned()
        self._settings(rules={'payment_due': {'steps': [0]}}).muted_workspaces.add(self.workspace)

        self.assertEqual(self._check(at(DUE)), [])

    def test_every_member_is_checked_with_their_own_settings(self):
        self._planned()
        self._settings(rules={})
        other = WorkspaceMemberFactory(workspace=self.workspace, role='viewer').user

        NotificationService.check_user(self.user.id, at(DUE))
        NotificationService.check_user(other.id, at(DUE))

        self.assertEqual([row.user for row in Notification.objects.all()], [other])


class BudgetReminderTests(NotificationTestCase):
    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.food = CategoryFactory(workspace=self.workspace, budget=self.budget, name='Food')
        self.period = PeriodFactory(
            workspace=self.workspace, budget=self.budget, start_date=date(2026, 7, 1), end_date=date(2026, 7, 31)
        )
        CategoryBudget.objects.create(
            workspace=self.workspace,
            period=self.period,
            category=self.food,
            currency=self.account.currency,
            amount=Decimal('500.00'),
        )
        self._settings(rules={'budget_limit': {'steps': [80, 100]}})

    def _spend(self, amount, day=DUE):
        trans = TransactionFactory(
            workspace=self.workspace,
            account=self.account,
            category=self.food,
            type='expense',
            amount=Decimal(amount),
            date=day,
        )
        TransactionItemFactory(transaction=trans, line_total=Decimal(amount), category=None)

    def test_each_share_of_the_plan_reminds_once(self):
        self._spend('399.00')
        self.assertEqual(self._check(at(DUE)), [])

        self._spend('1.00')
        reached = self._check(at(DUE))
        self.assertEqual([(row.data['name'], row.data['percent']) for row in reached], [('Food', 80)])
        self.assertEqual(self._check(at(DUE)), [])

        self._spend('150.00')
        self.assertEqual([row.data['percent'] for row in self._check(at(DUE))], [110])

    def test_a_jump_over_both_shares_reminds_once(self):
        self._spend('600.00')

        self.assertEqual(len(self._check(at(DUE))), 1)

    def test_only_the_running_period_counts(self):
        self._spend('600.00')

        self.assertEqual(self._check(at(date(2026, 8, 2))), [])


class LowBalanceReminderTests(NotificationTestCase):
    def setUp(self):
        super().setUp()
        self._settings(rules={'low_balance': {'steps': [7]}})
        self.account.opening_balance = Decimal('3000.00')
        self.account.save()

    def test_names_the_first_date_the_balance_runs_out(self):
        self._planned(DUE, amount=Decimal('2500.00'))
        self._planned(DUE + timedelta(days=1), amount=Decimal('700.00'), name='Insurance')

        rows = self._check(at(DUE - timedelta(days=2)))

        self.assertEqual([(row.event_date, row.data['amount']) for row in rows], [(DUE + timedelta(days=1), '200.00')])

    def test_income_of_the_same_day_counts_first(self):
        self._planned(DUE, amount=Decimal('3500.00'))
        self._planned(DUE, amount=Decimal('1000.00'), type='income', name='Salary')

        self.assertEqual(self._check(at(DUE - timedelta(days=2))), [])

    def test_payments_beyond_the_chosen_days_do_not_count(self):
        self._planned(DUE, amount=Decimal('9000.00'))

        self.assertEqual(self._check(at(DUE - timedelta(days=8))), [])
        self.assertEqual(len(self._check(at(DUE - timedelta(days=7)))), 1)

    def test_an_account_already_below_zero_is_left_alone(self):
        self.account.opening_balance = Decimal('-50.00')
        self.account.save()
        self._planned(DUE)

        self.assertEqual(self._check(at(DUE)), [])


class ReminderListTests(NotificationTestCase):
    def _items(self):
        data = self.get('/api/notifications', **self.auth_headers())
        self.assertStatus(200)
        return data

    def test_shows_the_payment_as_it_is_now(self):
        planned = self._planned()
        self._check(at(DUE))
        planned.name, planned.amount = 'New rent', Decimal('2600.00')
        planned.save()

        item = self._items()['items'][0]

        self.assertEqual((item['name'], item['amount'], item['currency_code']), ('New rent', '2600.00', 'PLN'))
        self.assertEqual((item['planned_id'], item['planned_type']), (planned.id, 'expense'))
        self.assertFalse(item['is_read'])

    def test_a_paid_payments_reminder_disappears(self):
        planned = self._planned()
        self._check(at(DUE))
        self.assertEqual(self._items()['unread_count'], 1)

        planned.status = 'done'
        planned.save()

        self.assertEqual(self._items(), {'items': [], 'unread_count': 0})

    def test_a_moved_payments_old_reminder_disappears(self):
        planned = self._planned()
        self._check(at(DUE))
        planned.planned_date = DUE + timedelta(days=5)
        planned.save()

        self.assertEqual(self._items()['items'], [])

    def test_leaving_a_workspace_takes_its_reminders_away(self):
        foreign = WorkspaceFactory()
        member = WorkspaceMemberFactory(workspace=foreign, user=self.user, role='member')
        NotificationFactory(user=self.user, workspace=foreign)
        self.assertEqual(len(self._items()['items']), 1)

        member.delete()

        self.assertEqual(self._items()['items'], [])

    def test_reminders_of_other_users_are_never_listed_or_marked(self):
        other = NotificationFactory(workspace=self.workspace)

        self.assertEqual(self._items()['items'], [])
        self.post('/api/notifications/read', {'ids': [other.id]}, **self.auth_headers())
        self.assertStatus(204)
        other.refresh_from_db()
        self.assertIsNone(other.read_at)

    def test_marks_one_and_then_all_as_read(self):
        first, _second = NotificationFactory.create_batch(2, user=self.user, workspace=self.workspace)

        self.post('/api/notifications/read', {'ids': [first.id]}, **self.auth_headers())
        self.assertEqual(self.get('/api/notifications/unread-count', **self.auth_headers()), {'unread_count': 1})
        self.post('/api/notifications/read', {}, **self.auth_headers())
        self.assertEqual(self.get('/api/notifications/unread-count', **self.auth_headers()), {'unread_count': 0})

    def test_requires_a_signed_in_user(self):
        self.get('/api/notifications')
        self.assertStatus(401)


class ReminderSettingsTests(NotificationTestCase):
    URL = '/api/notifications/settings'

    def test_defaults_without_a_stored_row(self):
        data = self.get(self.URL, **self.auth_headers())

        self.assertEqual(data['rules'], default_rules())
        self.assertEqual((data['timezone'], data['remind_at']), ('', '09:00:00'))
        self.assertEqual(data['limits']['payment_due']['unit'], 'hours_before')
        self.assertFalse(NotificationSettings.objects.exists())

    def test_changes_only_what_is_sent(self):
        self.patch(self.URL, {'timezone': 'Europe/Warsaw', 'remind_at': '18:30'}, **self.auth_headers())
        rule = {'in_app': True, 'email': True, 'steps': [6, 48, 48]}
        data = self.patch(self.URL, {'rules': {'payment_due': rule}}, **self.auth_headers())

        self.assertStatus(200)
        self.assertEqual((data['timezone'], data['remind_at']), ('Europe/Warsaw', '18:30:00'))
        self.assertEqual(data['rules']['payment_due'], {**rule, 'steps': [48, 6]})
        self.assertEqual(data['rules']['overdue'], default_rules()['overdue'])

    def test_refuses_values_outside_the_limits(self):
        def rule(steps):
            return {'in_app': True, 'email': False, 'steps': steps}

        for body in (
            {'timezone': 'Mars/Base'},
            {'remind_at': '25:00'},
            {'rules': {'payment_due': rule([])}},
            {'rules': {'payment_due': rule([-1])}},
            {'rules': {'payment_due': rule([1441])}},
            {'rules': {'payment_due': rule([1, 2, 3, 4, 5, 6])}},
            {'rules': {'low_balance': rule([3, 7])}},
            {'rules': {'weather': rule([1])}},
        ):
            with self.subTest(body=body):
                self.patch(self.URL, body, **self.auth_headers())
                self.assertStatus(422)

    def test_mutes_only_the_users_own_workspaces(self):
        foreign = WorkspaceFactory()

        data = self.patch(self.URL, {'muted_workspace_ids': [self.workspace.id, foreign.id]}, **self.auth_headers())

        self.assertEqual(data['muted_workspace_ids'], [self.workspace.id])

    def test_a_broken_stored_blob_reads_as_the_defaults(self):
        NotificationSettings.objects.create(
            user=self.user, rules={'payment_due': {'steps': 'x', 'email': 1}, 'overdue': [], 'gone': {}}
        )

        self.assertEqual(self.get(self.URL, **self.auth_headers())['rules'], default_rules())


@override_settings(CELERY_TASK_ALWAYS_EAGER=True)
class ReminderEmailTests(NotificationTestCase):
    def _run(self, now):
        with self.captureOnCommitCallbacks(execute=True):
            NotificationService.check_user(self.user.id, now)

    def test_one_message_carries_every_new_reminder(self):
        self._planned()
        self._planned(name='Phone', amount=Decimal('49.90'))
        self._settings(rules={'payment_due': {'email': True, 'steps': [24]}})

        self._run(at(DUE - timedelta(days=1)))
        self._run(at(DUE - timedelta(days=1), 12))

        self.assertEqual(len(mail.outbox), 1)
        message = mail.outbox[0]
        self.assertEqual((message.to, message.subject), ([self.user.email], '2 notifications - Owlgarth Finances'))
        self.assertIn('Rent, 2,500.00 PLN: due tomorrow', message.body)
        self.assertIn('Phone, 49.90 PLN: due tomorrow', message.body)
        self.assertIn(self.workspace.name, message.body)
        self.assertIn('/notifications', message.body)

    def test_email_only_reminders_stay_off_the_bell(self):
        self._planned()
        self._settings(rules={'payment_due': {'in_app': False, 'email': True, 'steps': [0]}})

        self._run(at(DUE))

        self.assertEqual(len(mail.outbox), 1)
        self.assertIn('Rent, 2,500.00 PLN: due today', mail.outbox[0].subject)
        self.assertEqual(NotificationService.unread_count(self.user), 0)

    def test_an_unverified_address_gets_no_email(self):
        self.user.email_verified = False
        self.user.save()
        self._planned()
        self._settings(rules={'payment_due': {'email': True, 'steps': [0]}})

        self._run(at(DUE))

        self.assertEqual(mail.outbox, [])
        self.assertEqual(NotificationService.unread_count(self.user), 1)

    def test_every_kind_has_its_sentence(self):
        income = self._planned(type='income', name='Salary')
        base = {'user': self.user, 'workspace': self.workspace, 'event_date': DUE}
        budget = {'name': 'Food', 'amount': '450.00', 'planned_amount': '500.00', 'percent': 90}
        cases = [
            ({'kind': 'income_due', 'planned_transaction': income}, 'Salary, 2,500.00 PLN: expected today'),
            ({'kind': 'overdue', 'planned_transaction': income}, 'Salary, 2,500.00 PLN: was expected on 10 Jul 2026'),
            (
                {'kind': 'budget_limit', 'data': {**budget, 'currency_code': 'PLN'}},
                'Food: 90% of the plan is spent (450.00 PLN of 500.00 PLN)',
            ),
            (
                {'kind': 'low_balance', 'data': {'name': 'Main', 'amount': '200.00', 'currency_code': 'PLN'}},
                'Main: planned payments exceed the balance by 200.00 PLN today',
            ),
        ]
        for fields, expected in cases:
            with self.subTest(kind=fields['kind']):
                self.assertEqual(NotificationService._line(Notification(**base, **fields), DUE), expected)


class ReminderTaskTests(NotificationTestCase):
    def test_the_periodic_task_queues_one_check_per_member_and_sweeps_old_rows(self):
        old = NotificationFactory(user=self.user, workspace=self.workspace)
        Notification.objects.filter(id=old.id).update(created_at=datetime.now(UTC) - timedelta(days=KEEP_DAYS, hours=1))
        UserFactory()
        inactive = WorkspaceMemberFactory(workspace=self.workspace, role='member').user
        inactive.is_active = False
        inactive.save()

        with mock.patch('notifications.tasks.check_user_notifications.delay') as delay:
            queued = send_notifications()

        ids = [call.args[0] for call in delay.call_args_list]
        self.assertEqual(len(ids), queued)
        self.assertIn(self.user.id, ids)
        self.assertNotIn(inactive.id, ids)
        self.assertEqual(len(ids), len(set(ids)))
        self.assertFalse(Notification.objects.filter(id=old.id).exists())

    def test_a_check_for_a_missing_user_does_nothing(self):
        self.assertEqual(check_user_notifications(0), 0)

    def test_tasks_retry(self):
        for task in (send_notifications, check_user_notifications):
            self.assertEqual((task.max_retries, task.autoretry_for), (3, (Exception,)))
