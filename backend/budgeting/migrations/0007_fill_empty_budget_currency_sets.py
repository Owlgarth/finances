"""Fill empty budget currency sets (D68).

A budget's currency set is never empty anymore: BudgetService.create fills
the workspace's main currency for an omitted/empty payload and BudgetUpdate
rejects an explicitly empty list. This migration fills the sets that predate
the rule (AD-10): the main currency (position 0 of the workspace's enabled
list) first, then every distinct currency the budget has CategoryBudget rows
in, ordered by the workspace's WorkspaceCurrency.position; currencies with
plans but no enablement row append after the enabled ones, in Currency.code
order for determinism. Positions are rewritten 0..n-1. The rows are derived
from plan data, so the reverse migration is a no-op.
"""

from django.db import migrations


def fill_empty_currency_sets(apps, schema_editor):
    Budget = apps.get_model('budgeting', 'Budget')
    BudgetCurrency = apps.get_model('budgeting', 'BudgetCurrency')
    CategoryBudget = apps.get_model('budgeting', 'CategoryBudget')
    Currency = apps.get_model('currencies', 'Currency')
    WorkspaceCurrency = apps.get_model('currencies', 'WorkspaceCurrency')

    empty_budgets = Budget.objects.filter(currencies__isnull=True).order_by('id').iterator(chunk_size=500)
    for budget in empty_budgets:
        enabled_ids = list(
            WorkspaceCurrency.objects.filter(workspace_id=budget.workspace_id)
            .order_by('position', 'id')
            .values_list('currency_id', flat=True)
        )
        plan_ids = set(
            CategoryBudget.objects.filter(category__budget_id=budget.id).values_list('currency_id', flat=True)
        )
        main_id = enabled_ids[0] if enabled_ids else None
        # Main currency first, then the planned currencies in enabled-list
        # order (the main one is already placed), then planned currencies
        # with no enablement row, alphabetically by code.
        unenabled_by_code = {
            row['id']: row['code']
            for row in Currency.objects.filter(id__in=plan_ids.difference(enabled_ids)).values('id', 'code')
        }
        ordered = ([main_id] if main_id is not None else []) + [
            currency_id for currency_id in enabled_ids if currency_id in plan_ids and currency_id != main_id
        ]
        ordered.extend(sorted(plan_ids.difference(enabled_ids), key=lambda currency_id: unenabled_by_code[currency_id]))
        # Dedupe preserving first occurrence (mirrors _set_currencies' idiom).
        ordered = list(dict.fromkeys(ordered))
        BudgetCurrency.objects.bulk_create(
            BudgetCurrency(budget=budget, currency_id=currency_id, position=position)
            for position, currency_id in enumerate(ordered)
        )


def restore_empty_currency_sets(apps, schema_editor):
    # The fill derives its rows from plan data; there is nothing to restore.
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('budgeting', '0006_budget_month_start_day_and_more'),
    ]

    operations = [
        migrations.RunPython(fill_empty_currency_sets, restore_empty_currency_sets),
    ]
