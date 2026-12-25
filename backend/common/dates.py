"""Calendar dates as the user means them."""

from datetime import date
from typing import Annotated

from django.utils import timezone
from django.utils.translation import gettext as _
from pydantic import AfterValidator

# Outside this range a date is a typing mistake (0026, 2206), and a budget
# would have to create periods all the way to it.
MIN_RECORD_DATE = date(1970, 1, 1)
MAX_YEARS_AHEAD = 10


def _within_record_range(value: date) -> date:
    last_year = timezone.localdate().year + MAX_YEARS_AHEAD
    if value < MIN_RECORD_DATE or value.year > last_year:
        raise ValueError(
            _('The year must be between %(first)s and %(last)s') % {'first': MIN_RECORD_DATE.year, 'last': last_year}
        )
    return value


# The type of every date a user enters.
RecordDate = Annotated[date, AfterValidator(_within_record_range)]
