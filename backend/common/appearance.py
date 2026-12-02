"""Appearance registry loaded from the canonical appearance.json file.

appearance.json is the single source of truth shared with the frontend (which
imports it cross-tree via a relative import). This module is the backend's
typed view of it; schema validators read these constants instead of
hardcoding icon and color lists.
"""

import json
from pathlib import Path

REGISTRY_PATH = Path(__file__).resolve().parent / 'appearance.json'

with open(REGISTRY_PATH, encoding='utf-8') as f:
    _REGISTRY = json.load(f)

ICON_NAMES: tuple[str, ...] = tuple(_REGISTRY['icons'])
COLOR_KEYS: tuple[str, ...] = tuple(_REGISTRY['colors'])
