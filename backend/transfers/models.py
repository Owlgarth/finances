"""Transfer model - money movement that is neither income nor spending."""

from django.db import models
from django.db.models import F, Q

from common.models import WorkspaceScopedModel


class Transfer(WorkspaceScopedModel):
    """Money moved between two accounts, or between an account and a person.

    Never income or expense. With both accounts set, the money stays in the
    workspace. With one account missing, the money was sent to or received
    from `counterparty`, someone whose account is not tracked here.

    Same currency: both amounts equal. Different currencies: both amounts
    explicit; the exchange rate is implied (to_amount / from_amount) and
    never stored. With one account, both amounts are in its currency.
    """

    from_account = models.ForeignKey(
        'accounts.Account', on_delete=models.PROTECT, null=True, blank=True, related_name='transfers_out'
    )
    to_account = models.ForeignKey(
        'accounts.Account', on_delete=models.PROTECT, null=True, blank=True, related_name='transfers_in'
    )
    # Who is on the side without an account; empty when both accounts are set.
    counterparty = models.CharField(max_length=120, blank=True, default='')
    from_amount = models.DecimalField(max_digits=15, decimal_places=2)
    to_amount = models.DecimalField(max_digits=15, decimal_places=2)
    date = models.DateField()
    description = models.TextField(blank=True, default='')

    class Meta:
        db_table = 'transfers'
        indexes = [
            models.Index(fields=['from_account', 'date']),
            models.Index(fields=['to_account', 'date']),
            models.Index(fields=['workspace', 'date']),
        ]
        constraints = [
            models.CheckConstraint(condition=~Q(from_account=F('to_account')), name='transfer_accounts_differ'),
            models.CheckConstraint(
                condition=(
                    Q(from_account__isnull=False, to_account__isnull=False, counterparty='')
                    | ((Q(from_account__isnull=True) ^ Q(to_account__isnull=True)) & ~Q(counterparty=''))
                ),
                name='transfer_account_or_counterparty',
            ),
        ]

    def __str__(self):
        return f'{self.date}: {self.from_name} → {self.to_name} ({self.from_amount})'

    @property
    def own_account(self):
        """The account this workspace surely has: the sending one when both are set."""
        return self.from_account or self.to_account

    @property
    def from_name(self) -> str:
        return self.from_account.name if self.from_account else self.counterparty

    @property
    def to_name(self) -> str:
        return self.to_account.name if self.to_account else self.counterparty
