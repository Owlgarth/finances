"""Registry content checks for the shared appearance registry (common/appearance.json)."""

import json

from django.test import SimpleTestCase

from common.appearance import COLOR_KEYS, ICON_NAMES, REGISTRY_PATH

EXPECTED_COLOR_KEYS = (
    'neutral',
    'positive',
    'negative',
    'warning',
    'blue',
    'violet',
    'pink',
    'cyan',
    'teal',
    'indigo',
)


class TestAppearanceRegistry(SimpleTestCase):
    """The JSON registry and the typed module stay in agreement."""

    def test_icon_names_are_thirty_unique_kebab_keys(self):
        self.assertEqual(len(ICON_NAMES), 30)
        self.assertEqual(len(set(ICON_NAMES)), 30)
        for name in ICON_NAMES:
            self.assertRegex(name, r'^[a-z0-9-]+$')

    def test_color_keys_are_the_ten_palette_keys(self):
        self.assertEqual(COLOR_KEYS, EXPECTED_COLOR_KEYS)

    def test_json_file_and_module_agree(self):
        with open(REGISTRY_PATH, encoding='utf-8') as f:
            registry = json.load(f)
        self.assertEqual(tuple(registry['icons']), ICON_NAMES)
        self.assertEqual(tuple(registry['colors']), COLOR_KEYS)
        for name in registry['icons']:
            self.assertRegex(name, r'^[a-z0-9-]+$')
