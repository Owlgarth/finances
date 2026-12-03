"""Factory Boy factories for the categories app."""

import factory
from factory.django import DjangoModelFactory

from categories.models import Category, CategoryMerge


class CategoryFactory(DjangoModelFactory):
    class Meta:
        model = Category

    budget = factory.SubFactory('budgeting.factories.BudgetFactory')
    workspace = factory.LazyAttribute(lambda obj: obj.budget.workspace)
    name = factory.Sequence(lambda n: f'Category {n}')
    is_archived = False
    created_by = factory.SubFactory('common.tests.factories.UserFactory')


class CategoryMergeFactory(DjangoModelFactory):
    """A merge-undo record. The target lands in the record's budget."""

    class Meta:
        model = CategoryMerge

    budget = factory.SubFactory('budgeting.factories.BudgetFactory')
    workspace = factory.LazyAttribute(lambda obj: obj.budget.workspace)
    source_name = factory.Sequence(lambda n: f'Merged Category {n}')
    source_archived = False
    target = factory.SubFactory('categories.factories.CategoryFactory', budget=factory.SelfAttribute('..budget'))
