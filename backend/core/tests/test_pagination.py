"""Unit tests for the shared pagination helper in core.schemas.pagination."""

from django.test import TestCase
from pydantic import TypeAdapter
from pydantic import ValidationError as PydanticValidationError

from common.tests.factories import UserFactory
from core.schemas.pagination import ALLOWED_PAGE_SIZES, PageSize, paginate_queryset
from users.models import User

PAGE_SIZE_ADAPTER = TypeAdapter(PageSize)


class TestPaginateQueryset(TestCase):
    """Page-clamping contract of paginate_queryset, independent of any endpoint.

    Assertions are count/meta based because User.objects.all() has no
    Meta.ordering guarantee - only counts and returned page numbers are
    deterministic across runs.
    """

    def test_out_of_range_page_serves_last_valid_page(self):
        """A stale page beyond a shrunken total returns the last page, not an empty one."""
        UserFactory.create_batch(30)

        items, total, page, page_size, total_pages = paginate_queryset(User.objects.all(), page=5, page_size=25)

        self.assertEqual(total, 30)
        self.assertEqual(total_pages, 2)
        self.assertEqual(page, 2)
        self.assertEqual(len(items), 5)

    def test_out_of_range_page_on_single_page_result_serves_page_one(self):
        UserFactory.create_batch(3)

        items, total, page, page_size, total_pages = paginate_queryset(User.objects.all(), page=99, page_size=25)

        self.assertEqual(total, 3)
        self.assertEqual(total_pages, 1)
        self.assertEqual(page, 1)
        self.assertEqual(len(items), 3)

    def test_in_range_page_unchanged(self):
        UserFactory.create_batch(30)

        with self.assertNumQueries(2):  # COUNT + LIMIT/OFFSET slice - never a full load
            items, total, page, page_size, total_pages = paginate_queryset(User.objects.all(), page=2, page_size=25)

        self.assertEqual(page, 2)
        self.assertEqual(len(items), 5)
        self.assertEqual(total, 30)
        self.assertEqual(total_pages, 2)

    def test_page_below_one_clamps_to_first_page(self):
        UserFactory.create_batch(30)

        items, _, page, _, _ = paginate_queryset(User.objects.all(), page=0, page_size=25)

        self.assertEqual(page, 1)
        self.assertEqual(len(items), 25)

    def test_empty_queryset_reports_page_one(self):
        items, total, page, page_size, total_pages = paginate_queryset(User.objects.none(), page=7, page_size=25)

        self.assertEqual(items, [])
        self.assertEqual(total, 0)
        self.assertEqual(page, 1)
        self.assertEqual(total_pages, 0)


class TestPageSizeValidator(TestCase):
    """Request-validation contract: out-of-allowlist page_size is rejected, not rewritten."""

    def test_out_of_allowlist_size_rejected_naming_allowed_sizes(self):
        """The rejection message names every allowed size (the silent 25-row fallback is gone)."""
        with self.assertRaises(PydanticValidationError) as ctx:
            PAGE_SIZE_ADAPTER.validate_python(7)

        self.assertIn('page_size must be one of: 10, 25, 50, 100, 200', ctx.exception.errors()[0]['msg'])

    def test_every_allowed_size_validates(self):
        for size in ALLOWED_PAGE_SIZES:
            self.assertEqual(PAGE_SIZE_ADAPTER.validate_python(size), size)
