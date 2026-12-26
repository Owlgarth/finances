"""Tests for user profile management."""

import shutil
import unittest

from django.contrib.auth import get_user_model
from django.core.management import call_command

from core.tests.base import AuthTestCase
from users.models import DensityChoices, StartPageChoices, ThemeChoices, UserPreferences


class TestUserUpdate(AuthTestCase):
    """Tests for user profile update."""

    def test_update_email_ignored(self):
        """Test that email field is ignored on profile update."""
        token = self.register_and_login('update_test@example.com', 'password123', 'Update Test')

        data = self.patch('/api/users/me', {'email': 'newemail@example.com'}, **self.auth_headers(token))
        self.assertStatus(200)
        self.assertEqual(data['email'], 'update_test@example.com')

    def test_update_full_name(self):
        """Test updating user full name."""
        token = self.register_and_login('name_test@example.com', 'password123', 'Name Test')

        data = self.patch('/api/users/me', {'full_name': 'Updated Name'}, **self.auth_headers(token))
        self.assertStatus(200)
        self.assertEqual(data['full_name'], 'Updated Name')

    def test_update_multiple_fields(self):
        """Test updating multiple fields at once (email is ignored)."""
        token = self.register_and_login('multi_test@example.com', 'password123', 'Multi Test')

        data = self.patch(
            '/api/users/me',
            {
                'email': 'multi_new@example.com',
                'full_name': 'Multi Updated',
            },
            **self.auth_headers(token),
        )
        self.assertStatus(200)
        self.assertEqual(data['email'], 'multi_test@example.com')
        self.assertEqual(data['full_name'], 'Multi Updated')

    def test_update_without_auth(self):
        """Test that update requires authentication."""
        self.patch('/api/users/me', {'full_name': 'Should Not Work'})
        self.assertStatus(401)


class TestPasswordChange(AuthTestCase):
    """Tests for password change functionality."""

    def test_change_password_success(self):
        """Test successful password change."""
        token = self.register_and_login('change_pass@example.com', 'oldpassword123', 'Password Test')
        before = get_user_model().objects.get(email='change_pass@example.com').password_changed_at

        data = self.put(
            '/api/users/me/password',
            {
                'current_password': 'oldpassword123',
                'new_password': 'newpassword456',
            },
            **self.auth_headers(token),
        )
        self.assertStatus(200)
        self.assertIn('successfully', data['message'].lower())

        # password_changed_at must be re-persisted by the change (update_fields fix)
        user = get_user_model().objects.get(email='change_pass@example.com')
        self.assertGreater(user.password_changed_at, before)

        # Verify new password works
        self.post(
            '/api/auth/login',
            {
                'email': 'change_pass@example.com',
                'password': 'newpassword456',
            },
        )
        self.assertStatus(200)

    def test_change_password_wrong_current(self):
        """Wrong current password is a business failure: 400 with the stable invalid_password code."""
        token = self.register_and_login('wrong_current@example.com', 'correctpassword', 'Password Test')

        data = self.put(
            '/api/users/me/password',
            {
                'current_password': 'wrongpassword',
                'new_password': 'newpassword456',
            },
            **self.auth_headers(token),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'invalid_password')

    def test_change_password_without_auth(self):
        """Test that password change requires authentication."""
        self.put(
            '/api/users/me/password',
            {
                'current_password': 'oldpassword',
                'new_password': 'newpassword',
            },
        )
        self.assertStatus(401)

    def test_change_password_too_short(self):
        """Test password change with new password too short."""
        token = self.register_and_login('short_pass@example.com', 'oldpassword123', 'Password Test')

        self.put(
            '/api/users/me/password',
            {
                'current_password': 'oldpassword123',
                'new_password': 'short',
            },
            **self.auth_headers(token),
        )
        self.assertStatus(422)


class TestPreferences(AuthTestCase):
    """Tests for the language, number_format, and bookmark_visible_limit preference fields."""

    def test_get_preferences_defaults(self):
        """Fresh preferences carry the settings/registry defaults for the new fields."""
        token = self.register_and_login('prefs_default@example.com', 'password123', 'Prefs Test')

        data = self.get('/api/users/me/preferences', **self.auth_headers(token))
        self.assertStatus(200)
        self.assertEqual(data['calendar_start_day'], 1)
        self.assertEqual(data['font_family'], 'geist')
        self.assertEqual(data['language'], 'en')
        self.assertEqual(data['number_format'], 'en')
        self.assertEqual(data['theme'], 'system')
        self.assertEqual(data['start_page'], 'home')
        self.assertEqual(data['density'], 'comfortable')

    def test_update_language_and_number_format(self):
        """Valid registry codes are accepted and persisted."""
        token = self.register_and_login('prefs_update@example.com', 'password123', 'Prefs Test')

        data = self.patch(
            '/api/users/me/preferences',
            {'language': 'uk', 'number_format': 'eu'},
            **self.auth_headers(token),
        )
        self.assertStatus(200)
        self.assertEqual(data['language'], 'uk')
        self.assertEqual(data['number_format'], 'eu')

    def test_update_invalid_language_rejected(self):
        """Language codes outside the registry are rejected with 400."""
        token = self.register_and_login('prefs_bad_lang@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'language': 'xx'}, **self.auth_headers(token))
        self.assertStatus(400)
        self.assertEqual(data['detail'], 'language must be one of: en, uk, pl')

    def test_update_invalid_number_format_rejected(self):
        """Number format codes outside the registry are rejected with 400."""
        token = self.register_and_login('prefs_bad_fmt@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'number_format': 'xx'}, **self.auth_headers(token))
        self.assertStatus(400)
        self.assertEqual(data['detail'], 'number_format must be one of: en, eu')

    def test_validation_is_registry_driven(self):
        """Every registry entry validates - the check is not a hardcoded 'en' allowlist."""
        token = self.register_and_login('prefs_registry@example.com', 'password123', 'Prefs Test')

        data = self.patch(
            '/api/users/me/preferences',
            {'language': 'pl', 'number_format': 'eu'},
            **self.auth_headers(token),
        )
        self.assertStatus(200)
        self.assertEqual(data['language'], 'pl')

    def test_update_font_jetbrains_mono_accepted(self):
        """The registry's second font is accepted and persisted.

        Regression test for the original bug: the old model-level font
        allowlist (deleted alongside this change) rejected jetbrains-mono
        with 422.
        """
        token = self.register_and_login('prefs_font_jb@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'font_family': 'jetbrains-mono'}, **self.auth_headers(token))
        self.assertStatus(200)
        self.assertEqual(data['font_family'], 'jetbrains-mono')

        data = self.get('/api/users/me/preferences', **self.auth_headers(token))
        self.assertStatus(200)
        self.assertEqual(data['font_family'], 'jetbrains-mono')

    def test_update_invalid_font_rejected(self):
        """Fonts outside the registry ('inter' was valid under the old choices) are rejected with 400."""
        token = self.register_and_login('prefs_bad_font@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'font_family': 'inter'}, **self.auth_headers(token))
        self.assertStatus(400)
        self.assertEqual(data['detail'], 'font_family must be one of: geist, jetbrains-mono')

    def test_update_invalid_calendar_start_day_rejected(self):
        """calendar_start_day outside 1-7 is rejected with 400 by the service."""
        token = self.register_and_login('prefs_bad_day@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'calendar_start_day': 13}, **self.auth_headers(token))
        self.assertStatus(400)
        self.assertEqual(data['detail'], 'calendar_start_day must be between 1 and 7')

    def test_update_wrong_type_still_422(self):
        """Wrong-typed payloads remain a Pydantic 422.

        Pins the semantic-vs-structural split: the service validates values,
        the schema layer validates types and shape.
        """
        token = self.register_and_login('prefs_type@example.com', 'password123', 'Prefs Test')

        self.patch('/api/users/me/preferences', {'calendar_start_day': 'abc'}, **self.auth_headers(token))
        self.assertStatus(422)

    def test_stale_font_value_self_heals(self):
        """A font_family stored outside the registry (legacy 'inter') heals to the default on read."""
        token = self.register_and_login('prefs_heal@example.com', 'password123', 'Prefs Test')

        self.get('/api/users/me/preferences', **self.auth_headers(token))
        self.assertStatus(200)
        user = get_user_model().objects.get(email='prefs_heal@example.com')
        UserPreferences.objects.filter(user=user).update(font_family='inter')

        data = self.get('/api/users/me/preferences', **self.auth_headers(token))
        self.assertStatus(200)
        self.assertEqual(data['font_family'], 'geist')

    def test_bookmark_visible_limit_defaults_to_5(self):
        """A fresh user's preferences expose the model default cap (5)."""
        token = self.register_and_login('prefs_bvl_default@example.com', 'password123', 'Prefs Test')

        data = self.get('/api/users/me/preferences', **self.auth_headers(token))
        self.assertStatus(200)
        self.assertEqual(data['bookmark_visible_limit'], 5)

    def test_update_bookmark_visible_limit(self):
        """Every allowlisted cap round-trips; 0 means 'all'."""
        token = self.register_and_login('prefs_bvl_set@example.com', 'password123', 'Prefs Test')

        for limit in (8, 3, 0):
            data = self.patch(
                '/api/users/me/preferences', {'bookmark_visible_limit': limit}, **self.auth_headers(token)
            )
            self.assertStatus(200)
            self.assertEqual(data['bookmark_visible_limit'], limit)

        data = self.get('/api/users/me/preferences', **self.auth_headers(token))
        self.assertStatus(200)
        self.assertEqual(data['bookmark_visible_limit'], 0)

    def test_update_invalid_bookmark_visible_limit_rejected(self):
        """Caps outside 0/3/5/8 are rejected with a 400 from the service (not a schema 422)."""
        token = self.register_and_login('prefs_bvl_bad@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'bookmark_visible_limit': 4}, **self.auth_headers(token))
        self.assertStatus(400)
        self.assertEqual(data['detail'], 'bookmark_visible_limit must be one of: 0, 3, 5, 8')

    def test_update_bookmark_visible_limit_wrong_type_still_422(self):
        """Wrong-typed payloads remain a Pydantic 422 (semantic-vs-structural split)."""
        token = self.register_and_login('prefs_bvl_type@example.com', 'password123', 'Prefs Test')

        self.patch('/api/users/me/preferences', {'bookmark_visible_limit': 'abc'}, **self.auth_headers(token))
        self.assertStatus(422)

    def test_update_theme_start_page_and_density(self):
        """Every valid value of the three display sets round-trips and reads back."""
        token = self.register_and_login('prefs_display@example.com', 'password123', 'Prefs Test')

        for field, values in (
            ('theme', ThemeChoices.values),
            ('start_page', StartPageChoices.values),
            ('density', DensityChoices.values),
        ):
            for value in values:
                data = self.patch('/api/users/me/preferences', {field: value}, **self.auth_headers(token))
                self.assertStatus(200)
                self.assertEqual(data[field], value)

                data = self.get('/api/users/me/preferences', **self.auth_headers(token))
                self.assertStatus(200)
                self.assertEqual(data[field], value)

    def test_update_invalid_theme_rejected(self):
        """Themes outside the choice set are rejected with a 400 from the service."""
        token = self.register_and_login('prefs_bad_theme@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'theme': 'neon'}, **self.auth_headers(token))
        self.assertStatus(400)
        self.assertEqual(data['detail'], 'theme must be one of: system, light, dark')

    def test_update_invalid_start_page_rejected(self):
        """Start pages outside the choice set are rejected with a 400 from the service."""
        token = self.register_and_login('prefs_bad_page@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'start_page': 'dashboard'}, **self.auth_headers(token))
        self.assertStatus(400)
        self.assertEqual(data['detail'], 'start_page must be one of: home, activity, budget')

    def test_update_invalid_density_rejected(self):
        """Densities outside the choice set are rejected with a 400 from the service."""
        token = self.register_and_login('prefs_bad_density@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'density': 'cozy'}, **self.auth_headers(token))
        self.assertStatus(400)
        self.assertEqual(data['detail'], 'density must be one of: comfortable, compact')

    def test_update_theme_wrong_type_still_422(self):
        """Wrong-typed payloads remain a Pydantic 422 (semantic-vs-structural split)."""
        token = self.register_and_login('prefs_theme_type@example.com', 'password123', 'Prefs Test')

        self.patch('/api/users/me/preferences', {'theme': 1}, **self.auth_headers(token))
        self.assertStatus(422)

    def test_guided_tour_is_offered_until_it_was_seen(self):
        token = self.register_and_login('prefs_tour@example.com', 'password123', 'Prefs Test')
        self.assertIs(self.get('/api/users/me/preferences', **self.auth_headers(token))['tutorial_seen'], False)

        data = self.patch('/api/users/me/preferences', {'tutorial_seen': True}, **self.auth_headers(token))
        self.assertStatus(200)
        self.assertIs(data['tutorial_seen'], True)

        # Another preference saved later does not bring the tour back.
        data = self.patch('/api/users/me/preferences', {'theme': 'dark'}, **self.auth_headers(token))
        self.assertIs(data['tutorial_seen'], True)

    def test_patch_one_display_field_leaves_others_untouched(self):
        """A one-field PATCH leaves every other field (old and new) unchanged."""
        token = self.register_and_login('prefs_partial@example.com', 'password123', 'Prefs Test')

        data = self.patch('/api/users/me/preferences', {'theme': 'dark'}, **self.auth_headers(token))
        self.assertStatus(200)
        self.assertEqual(data['theme'], 'dark')
        self.assertEqual(data['start_page'], 'home')
        self.assertEqual(data['density'], 'comfortable')
        self.assertEqual(data['calendar_start_day'], 1)
        self.assertEqual(data['font_family'], 'geist')
        self.assertEqual(data['language'], 'en')
        self.assertEqual(data['number_format'], 'en')
        self.assertEqual(data['bookmark_visible_limit'], 5)


@unittest.skipUnless(shutil.which('msgfmt'), 'gettext not installed')
class TestPreferencesMessageLocalization(AuthTestCase):
    """Accept-Language selection for preference validation messages.

    Requires compiled catalogs: setUpClass compiles them via
    ``manage.py compilemessages`` (msgfmt must be on PATH - hence the class
    skip guard; the Docker image ships gettext and its entrypoint compiles).
    Without .mo files the translated assertions fail by design.
    """

    POLISH_DETAIL = 'calendar_start_day musi mieć wartość od 1 do 7'
    UKRAINIAN_DETAIL = 'calendar_start_day має бути в межах від 1 до 7'
    ENGLISH_DETAIL = 'calendar_start_day must be between 1 and 7'

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        call_command('compilemessages', verbosity=0)

    def _patch_bad_calendar(self, accept_language: str | None):
        token = self.register_and_login('prefs_lang@example.com', 'password123', 'Prefs Test')
        kwargs = {'HTTP_ACCEPT_LANGUAGE': accept_language} if accept_language else {}
        data = self.patch('/api/users/me/preferences', {'calendar_start_day': 13}, **self.auth_headers(token), **kwargs)
        self.assertStatus(400)
        # The service raises ValidationError; the global handler in
        # config/urls.py returns {'detail': <plain string>}.
        return data['detail']

    def test_validator_message_polish(self):
        """The validator message renders in Polish under an Accept-Language: pl header."""
        detail = self._patch_bad_calendar('pl')
        self.assertIn(self.POLISH_DETAIL, detail)
        self.assertNotIn(self.ENGLISH_DETAIL, detail)

    def test_validator_message_ukrainian(self):
        """The validator message renders in Ukrainian under an Accept-Language: uk header."""
        detail = self._patch_bad_calendar('uk')
        self.assertIn(self.UKRAINIAN_DETAIL, detail)

    def test_validator_message_english_without_header(self):
        """Without an Accept-Language header the message falls back to the LANGUAGE_CODE default (English)."""
        detail = self._patch_bad_calendar(None)
        self.assertIn(self.ENGLISH_DETAIL, detail)

    def test_unknown_language_falls_back_to_english(self):
        """An unknown language code ('xx') negotiates to the English default."""
        detail = self._patch_bad_calendar('xx')
        self.assertIn(self.ENGLISH_DETAIL, detail)

    def test_q_values_pick_strongest_match(self):
        """q-values order the candidates: uk;q=0.9 wins over pl;q=0.8."""
        detail = self._patch_bad_calendar('uk;q=0.9, pl;q=0.8')
        self.assertIn(self.UKRAINIAN_DETAIL, detail)
