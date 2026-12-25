from datetime import time

from django.conf import settings
from django.db import models
from django.db.models import F, Q

from common.querysets import WorkspaceScopedQuerySet
from notifications.rules import NotificationKind


class NotificationSettings(models.Model):
    """One user's reminder settings, for every workspace they belong to.

    A user without a row gets the defaults (rules.default_rules). `rules` is
    always read through rules.normalize_rules, never raw.
    """

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='notification_settings'
    )
    # IANA name; empty until the app reports the browser's zone, read as UTC.
    timezone = models.CharField(max_length=64, blank=True, default='')
    # Planned payments carry a date and no time. This is the moment of that
    # date every "hours before" and "hours after" counts from.
    remind_at = models.TimeField(default=time(9, 0))
    rules = models.JSONField(default=dict)
    muted_workspaces = models.ManyToManyField('workspaces.Workspace', blank=True, related_name='+')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'notification_settings'

    def __str__(self):
        return f'Notification settings of {self.user_id}'


class NotificationQuerySet(WorkspaceScopedQuerySet):
    def visible_to(self, user):
        """The user's own reminders, without the ones that no longer apply.

        A reminder about a planned payment disappears the moment the payment
        is paid, skipped or moved to another date, and all reminders of a
        workspace disappear when the user leaves it. Nothing has to clean up.
        """
        return (
            self.filter(user=user, in_app=True, workspace__members__user=user)
            .filter(
                Q(planned_transaction__isnull=True)
                | Q(planned_transaction__status='pending', planned_transaction__planned_date=F('event_date'))
            )
            .select_related('workspace', 'planned_transaction__currency')
        )


class Notification(models.Model):
    """One reminder sent to one user.

    Derived and short-lived (old rows are swept): not part of the data export.
    The row also remembers that a reminder went out by email only, so the same
    reminder never goes out twice.
    """

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='notifications')
    workspace = models.ForeignKey('workspaces.Workspace', on_delete=models.CASCADE, related_name='notifications')
    kind = models.CharField(max_length=20, choices=NotificationKind.choices)
    # What makes this reminder unique: the kind, the thing and the step.
    dedup_key = models.CharField(max_length=200)
    planned_transaction = models.ForeignKey(
        'planned_transactions.PlannedTransaction',
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='notifications',
    )
    # The date the reminder is about.
    event_date = models.DateField()
    # Figures and names as they were when the reminder was made (budget and
    # balance kinds); planned kinds read the planned payment itself.
    data = models.JSONField(default=dict)
    in_app = models.BooleanField(default=True)
    read_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    objects = NotificationQuerySet.as_manager()

    class Meta:
        db_table = 'notifications'
        ordering = ['-created_at', '-id']
        constraints = [models.UniqueConstraint(fields=['user', 'dedup_key'], name='uniq_notification_per_user_key')]
        indexes = [models.Index(fields=['user', 'read_at'])]

    def __str__(self):
        return f'{self.kind} for {self.user_id}'
