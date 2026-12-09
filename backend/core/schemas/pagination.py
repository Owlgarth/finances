from math import ceil
from typing import Annotated, Generic, TypeVar

from django.db.models import QuerySet
from django.utils.translation import gettext as _
from pydantic import AfterValidator, BaseModel

T = TypeVar('T')

ALLOWED_PAGE_SIZES = [10, 25, 50, 100, 200]
DEFAULT_PAGE_SIZE = 25


def _validate_page_size(value: int) -> int:
    """Reject page sizes outside ALLOWED_PAGE_SIZES instead of rewriting them."""
    if value not in ALLOWED_PAGE_SIZES:
        raise ValueError(
            _('page_size must be one of: %(sizes)s') % {'sizes': ', '.join(str(size) for size in ALLOWED_PAGE_SIZES)}
        )
    return value


# Request-validation contract for paginated list endpoints: an out-of-allowlist
# page_size is rejected with a 422 naming the allowed sizes instead of being
# silently served as DEFAULT_PAGE_SIZE rows.
PageSize = Annotated[int, AfterValidator(_validate_page_size)]


class PaginatedOut(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int
    total_pages: int


def paginate_queryset(
    queryset: QuerySet,
    page: int = 1,
    page_size: int = DEFAULT_PAGE_SIZE,
) -> tuple[list, int, int, int, int]:
    """Slice a queryset into a single page of results.

    This issues exactly two SQL queries:
      1. SELECT COUNT(*) ...           — for the total row count
      2. SELECT ... LIMIT N OFFSET M   — for the page items only

    Django's QuerySet slicing compiles into SQL LIMIT/OFFSET — it does NOT
    load all rows into Python and slice them in memory. This is the same
    pattern used by DRF's PageNumberPagination.

    An out-of-range page serves the last valid page rather than an empty
    one; an empty queryset reads as page 1.

    `page_size` must be a member of ALLOWED_PAGE_SIZES - endpoints enforce
    that at request validation (the PageSize annotated type), and this
    helper slices with the value it is given.
    """
    if page < 1:
        page = 1

    total = queryset.count()
    total_pages = max(1, ceil(total / page_size)) if total > 0 else 0
    # A stale out-of-range page (rows deleted since, old bookmark) serves the
    # last valid page instead of an empty one; an empty result reads as page 1.
    page = min(page, max(total_pages, 1))
    offset = (page - 1) * page_size
    items = list(queryset[offset : offset + page_size])

    return items, total, page, page_size, total_pages
