"""Common schemas shared across domains."""

from typing import Annotated

from django.utils.translation import gettext as _
from pydantic import AfterValidator, BaseModel, Field

from common.appearance import COLOR_KEYS, ICON_NAMES


class MessageOut(BaseModel):
    """Generic message output schema."""

    message: str


class ErrorOut(BaseModel):
    """Error output schema."""

    error: str


class DetailOut(BaseModel):
    """Detail output schema."""

    detail: str


def _validate_icon_key(value: str) -> str:
    if value not in ICON_NAMES:
        raise ValueError(_('icon must be one of: %(keys)s') % {'keys': ', '.join(ICON_NAMES)})
    return value


def _validate_color_key(value: str) -> str:
    if value not in COLOR_KEYS:
        raise ValueError(_('color must be one of: %(keys)s') % {'keys': ', '.join(COLOR_KEYS)})
    return value


# Lucide icon key from the shared appearance.json registry, or null.
IconKey = Annotated[str, Field(max_length=50), AfterValidator(_validate_icon_key)]

# Palette swatch KEY from the shared appearance.json registry, never a hex
# value; or null.
ColorKey = Annotated[str, Field(max_length=20), AfterValidator(_validate_color_key)]
