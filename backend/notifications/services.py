"""Business logic for reminders: what is due, who hears about it, and how."""

from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.db import transaction as db_transaction
from django.utils import timezone

from accounts.models import Account
from accounts.services import AccountService
from budgeting.models import Period
from common.email import EmailService
from notifications.models import Notification, NotificationSettings
from notifications.rules import MAX_LEAD_HOURS, RULE_SPECS, NotificationKind, normalize_rules
from notifications.schemas import NotificationSettingsIn
from planned_transactions.models import PlannedTransaction
from transactions.services import TransactionService
from workspaces.models import Workspace, WorkspaceMember

User = get_user_model()

LIST_LIMIT = 100
KEEP_DAYS = 90
# A payment this late stops producing new reminders, so switching the feature
# on does not dig up every forgotten item.
OVERDUE_WINDOW = timedelta(hours=MAX_LEAD_HOURS)


@dataclass
class _Candidate:
    """A reminder that is due now; it becomes a row unless its key already exists."""

    kind: str
    key: str
    workspace: Workspace
    event_date: date
    planned: PlannedTransaction | None = None
    data: dict = field(default_factory=dict)


class NotificationSettingsService:
    @staticmethod
    def get(user) -> NotificationSettings:
        """The user's settings row, or an unsaved one holding the defaults."""
        return NotificationSettings.objects.filter(user=user).first() or NotificationSettings(user=user)

    @staticmethod
    def muted_ids(row: NotificationSettings) -> list[int]:
        return sorted(row.muted_workspaces.values_list('id', flat=True)) if row.pk else []

    @staticmethod
    def serialize(row: NotificationSettings) -> dict:
        return {
            'timezone': row.timezone,
            'remind_at': row.remind_at,
            'rules': normalize_rules(row.rules),
            'limits': {kind: vars(spec) for kind, spec in RULE_SPECS.items()},
            'muted_workspace_ids': NotificationSettingsService.muted_ids(row),
            'can_email': row.user.email_verified,
        }

    @staticmethod
    @db_transaction.atomic
    def update(user, data: NotificationSettingsIn) -> NotificationSettings:
        row, _created = NotificationSettings.objects.get_or_create(user=user)
        if data.timezone is not None:
            row.timezone = data.timezone
        if data.remind_at is not None:
            row.remind_at = data.remind_at
        if data.rules is not None:
            sent = {str(kind.value): rule.model_dump() for kind, rule in data.rules.items()}
            row.rules = {**normalize_rules(row.rules), **sent}
        row.save()
        if data.muted_workspace_ids is not None:
            # Only the user's own workspaces: a foreign id is ignored, never confirmed.
            row.muted_workspaces.set(
                WorkspaceMember.objects.filter(user=user, workspace_id__in=data.muted_workspace_ids).values_list(
                    'workspace_id', flat=True
                )
            )
        return row


class NotificationService:
    # ---- Reading ----

    @staticmethod
    def unread_count(user) -> int:
        return Notification.objects.visible_to(user).filter(read_at__isnull=True).count()

    @staticmethod
    def list(user) -> dict:
        rows = Notification.objects.visible_to(user)[:LIST_LIMIT]
        return {
            'items': [NotificationService._serialize(row) for row in rows],
            'unread_count': NotificationService.unread_count(user),
        }

    @staticmethod
    def mark_read(user, ids: 'list[int] | None') -> None:
        rows = Notification.objects.filter(user=user, read_at__isnull=True)
        if ids is not None:
            rows = rows.filter(id__in=ids)
        rows.update(read_at=timezone.now())

    @staticmethod
    def _serialize(row: Notification) -> dict:
        planned = row.planned_transaction
        # A planned reminder shows the payment as it is now, not as it was.
        live = (
            {
                'planned_id': planned.id,
                'planned_type': planned.type,
                'name': planned.name,
                'amount': planned.amount,
                'currency_code': planned.currency.code,
            }
            if planned
            else {}
        )
        return {
            'id': row.id,
            'kind': row.kind,
            'workspace_id': row.workspace_id,
            'workspace_name': row.workspace.name,
            'event_date': row.event_date,
            'is_read': row.read_at is not None,
            'created_at': row.created_at,
            **row.data,
            **live,
        }

    # ---- Checking ----

    @staticmethod
    def user_ids_to_check() -> 'list[int]':
        return list(
            User.objects.filter(is_active=True, workspace_memberships__isnull=False)
            .distinct()
            .values_list('id', flat=True)
        )

    @staticmethod
    def sweep(now: datetime) -> int:
        """Delete reminders older than KEEP_DAYS; returns how many went."""
        deleted, _per_model = Notification.objects.filter(created_at__lt=now - timedelta(days=KEEP_DAYS)).delete()
        return deleted

    @staticmethod
    @db_transaction.atomic
    def check_user(user_id: int, now: datetime | None = None) -> int:
        """Create every reminder that is due for one user; returns how many are new.

        Safe to run at any time and any number of times: the user row is locked
        and each reminder's key is unique, so a repeat run creates nothing and
        a run that was missed is caught up by the next one.
        """
        now = now or timezone.now()
        user = User.objects.select_for_update().filter(id=user_id, is_active=True).first()
        if user is None:
            return 0
        row = NotificationSettingsService.get(user)
        rules = {kind: rule for kind, rule in normalize_rules(row.rules).items() if rule['in_app'] or rule['email']}
        if not rules:
            return 0

        workspaces = Workspace.objects.filter(members__user=user).exclude(
            id__in=NotificationSettingsService.muted_ids(row)
        )
        due = [
            candidate
            for workspace in workspaces
            for candidate in NotificationService._candidates(workspace, rules, row, now)
        ]
        known = set(
            Notification.objects.filter(user=user, dedup_key__in=[c.key for c in due]).values_list(
                'dedup_key', flat=True
            )
        )
        fresh = [candidate for candidate in due if candidate.key not in known]
        rows = Notification.objects.bulk_create(
            Notification(
                user=user,
                workspace=candidate.workspace,
                kind=candidate.kind,
                dedup_key=candidate.key,
                planned_transaction=candidate.planned,
                event_date=candidate.event_date,
                data=candidate.data,
                in_app=rules[candidate.kind]['in_app'],
            )
            for candidate in fresh
        )
        to_mail = [notice for notice in rows if rules[notice.kind]['email']]
        if to_mail and user.email_verified:
            today = now.astimezone(NotificationService._zone(row)).date()
            db_transaction.on_commit(lambda: NotificationService._send_email(user, to_mail, today))
        return len(rows)

    @staticmethod
    def _zone(row: NotificationSettings) -> ZoneInfo:
        return ZoneInfo(row.timezone or 'UTC')

    @staticmethod
    def _candidates(workspace, rules: dict, row: NotificationSettings, now: datetime) -> Iterator[_Candidate]:
        today = now.astimezone(NotificationService._zone(row)).date()
        yield from NotificationService._planned_candidates(workspace, rules, row, now, today)
        if NotificationKind.BUDGET_LIMIT in rules:
            yield from NotificationService._budget_candidates(
                workspace, rules[NotificationKind.BUDGET_LIMIT]['steps'], today
            )
        if NotificationKind.LOW_BALANCE in rules:
            yield from NotificationService._balance_candidates(
                workspace, rules[NotificationKind.LOW_BALANCE]['steps'][0], today
            )

    @staticmethod
    def _planned_candidates(workspace, rules, row, now, today) -> Iterator[_Candidate]:
        """Pending payments whose nearest step has passed.

        Only that nearest step counts: a payment added a day ahead gets the
        one-day reminder, not the three-day one as well.
        """
        pending = (
            PlannedTransaction.objects.for_workspace(workspace.id)
            .filter(
                status='pending',
                planned_date__gte=today - OVERDUE_WINDOW,
                planned_date__lte=today + timedelta(hours=MAX_LEAD_HOURS),
            )
            .select_related('currency')
            .order_by('planned_date', 'id')
        )
        for planned in pending:
            overdue = planned.planned_date < today
            if overdue:
                kind = NotificationKind.OVERDUE
            elif planned.type == 'income':
                kind = NotificationKind.INCOME_DUE
            else:
                kind = NotificationKind.PAYMENT_DUE
            if kind not in rules:
                continue
            # Compared in UTC: subtracting hours from a local time ignores the
            # hour a clock change adds or removes.
            due_at = datetime.combine(
                planned.planned_date, row.remind_at, tzinfo=NotificationService._zone(row)
            ).astimezone(UTC)
            direction = 1 if overdue else -1
            passed = [step for step in rules[kind]['steps'] if now >= due_at + direction * timedelta(hours=step)]
            if not passed:
                continue
            step = max(passed) if overdue else min(passed)
            yield _Candidate(
                kind=kind,
                key=f'{kind}:{planned.id}:{planned.planned_date}:{step}',
                workspace=workspace,
                event_date=planned.planned_date,
                planned=planned,
            )

    @staticmethod
    def _budget_candidates(workspace, steps: 'list[int]', today: date) -> Iterator[_Candidate]:
        """Categories of the running periods whose spending reached a share of the plan."""
        periods = (
            Period.objects.for_workspace(workspace.id)
            .filter(start_date__lte=today, end_date__gte=today, budget__is_active=True)
            .prefetch_related('category_budgets__category', 'category_budgets__currency')
        )
        for period in periods:
            planned = [cb for cb in period.category_budgets.all() if cb.amount > 0]
            if not planned:
                continue
            spent = {
                (row['effective_category_id'], row['currency_code']): row['total']
                for row in TransactionService.actuals_by_category(
                    workspace.id, period.budget_id, period.start_date, period.end_date
                )
            }
            for cb in planned:
                total = spent.get((cb.category_id, cb.currency.code), Decimal('0'))
                percent = int(total * 100 / cb.amount)
                passed = [step for step in steps if percent >= step]
                if not passed:
                    continue
                yield _Candidate(
                    kind=NotificationKind.BUDGET_LIMIT,
                    key=f'budget_limit:{period.id}:{cb.category_id}:{cb.currency.code}:{max(passed)}',
                    workspace=workspace,
                    event_date=today,
                    data={
                        'name': cb.category.name,
                        'budget_id': period.budget_id,
                        'amount': str(total),
                        'planned_amount': str(cb.amount),
                        'currency_code': cb.currency.code,
                        'percent': percent,
                    },
                )

    @staticmethod
    def _balance_candidates(workspace, days: int, today: date) -> Iterator[_Candidate]:
        """Accounts whose balance will not cover what is planned or already reserved.

        Walks each account's pending items and later-dated records in date
        order and reports the first date the balance would fall below zero. An
        account that is already below zero (a credit card) is left alone.
        """
        until = today + timedelta(days=days)
        accounts = {
            account.id: account
            for account in Account.objects.for_workspace(workspace.id)
            .filter(is_archived=False)
            .select_related('currency')
        }
        movements: dict[int, list[tuple[date, Decimal]]] = {}
        pending = (
            PlannedTransaction.objects.for_workspace(workspace.id)
            .filter(
                status='pending',
                planned_date__lte=until,
            )
            .values_list('account_id', 'to_account_id', 'planned_date', 'type', 'amount')
        )
        for account_id, to_account_id, on, kind, amount in pending:
            source, target = accounts.get(account_id), accounts.get(to_account_id)
            if source:
                movements.setdefault(source.id, []).append((on, amount if kind == 'income' else -amount))
            # What arrives in another currency is not known before the day.
            if target and source and target.currency_id == source.currency_id:
                movements.setdefault(target.id, []).append((on, amount))
        for account_id, on, amount in AccountService.later_movements(accounts, until):
            movements.setdefault(account_id, []).append((on, amount))
        figures = AccountService.figures(accounts[account_id] for account_id in movements)
        for account_id, items in movements.items():
            account = accounts[account_id]
            balance = figures[account_id].balance
            if balance < 0:
                continue
            # Income first within a day: money that arrives that day counts.
            for on, amount in sorted(items, key=lambda item: (item[0], -item[1])):
                balance += amount
                if balance < 0:
                    short_on = max(on, today)
                    yield _Candidate(
                        kind=NotificationKind.LOW_BALANCE,
                        key=f'low_balance:{account.id}:{on}',
                        workspace=workspace,
                        event_date=short_on,
                        data={
                            'name': account.name,
                            'account_id': account.id,
                            'amount': str(-balance),
                            'currency_code': account.currency.code,
                        },
                    )
                    break

    # ---- Email ----

    @staticmethod
    def _line(notice: Notification, today: date) -> str:
        """One reminder as an English sentence; every email of the app is English."""
        item = NotificationService._serialize(notice)
        money = f'{Decimal(item["amount"]):,.2f} {item["currency_code"]}'
        days = (notice.event_date - today).days
        when = {0: 'today', 1: 'tomorrow'}.get(days, f'on {notice.event_date:%d %b %Y}')
        if notice.kind == NotificationKind.PAYMENT_DUE:
            return f'{item["name"]}, {money}: due {when}'
        if notice.kind == NotificationKind.INCOME_DUE:
            return f'{item["name"]}, {money}: expected {when}'
        if notice.kind == NotificationKind.OVERDUE:
            verb = 'was expected' if item['planned_type'] == 'income' else 'was due'
            return f'{item["name"]}, {money}: {verb} on {notice.event_date:%d %b %Y}'
        if notice.kind == NotificationKind.BUDGET_LIMIT:
            planned = f'{Decimal(item["planned_amount"]):,.2f} {item["currency_code"]}'
            return f'{item["name"]}: {item["percent"]}% of the plan is spent ({money} of {planned})'
        return f'{item["name"]}: planned payments exceed the balance by {money} {when}'

    @staticmethod
    def _send_email(user, notices: 'list[Notification]', today: date) -> None:
        """All reminders of one check go out as a single message."""
        lines = [
            # Names are free text; a line break in one would break the subject.
            {'text': ' '.join(NotificationService._line(notice, today).split()), 'workspace': notice.workspace.name}
            for notice in notices
        ]
        count = len(lines)
        EmailService.send_email(
            to=user.email,
            subject=f'{lines[0]["text"] if count == 1 else f"{count} notifications"} - Owlgarth Finances',
            template_name='email/reminders',
            context={'user_name': user.full_name or user.email, 'lines': lines},
        )
