"""Regression tests for the EMAIL_MODE settings dispatch.

config.settings builds the MAILERS setting at import time from env vars, and
pytest runs under config.test_settings (which forces the locmem mailer), so
the only honest way to exercise the console/file/smtp branches is a subprocess
with its own environment. The probe is network-free: it prints the MAILERS
setting, prints any deprecated EMAIL_* settings still defined, and
instantiates the default mailer - the constructor validates the OPTIONS
against the backend (unknown keys and a missing smtp host fail loudly) without
touching the network. Instantiation in file mode creates the output directory
(gitignored under backend/sent-emails/).

Every probe runs with RemovedInDjango2028Warning promoted to an error, so a
reintroduced EMAIL_* setting fails the settings import in every test here
instead of silently sitting on the deprecated surface.
"""

import json
import subprocess
import sys
from pathlib import Path

from django.test import SimpleTestCase

BACKEND_DIR = Path(__file__).resolve().parents[2]

_CONSOLE = 'django.core.mail.backends.console.EmailBackend'
_FILEBASED = 'django.core.mail.backends.filebased.EmailBackend'
_SMTP = 'django.core.mail.backends.smtp.EmailBackend'

# Lines printed: the MAILERS setting, the sorted names of deprecated EMAIL_*
# settings still defined by the settings module (empty when migrated), and the
# class path of the instantiated default mailer.
_PROBE = """
import json

import django

django.setup()

from django.conf import DEPRECATED_EMAIL_SETTINGS, settings
from django.core import mail

print(json.dumps(settings.MAILERS))
print(json.dumps(sorted(n for n in DEPRECATED_EMAIL_SETTINGS if hasattr(settings, n))))
backend = mail.mailers['default']
print(type(backend).__module__ + '.' + type(backend).__qualname__)
"""


def _probe_result(env_overrides: dict) -> subprocess.CompletedProcess:
    """Run the email probe in a fresh interpreter with a controlled environment."""
    env = {
        'DJANGO_SETTINGS_MODULE': 'config.settings',
        'SECRET_KEY': 'test-secret-key',
        'JWT_SECRET_KEY': 'test-jwt-secret-key',
        # Pin every var the asserted output depends on: load_dotenv() fills
        # unset vars from the developer's root .env, whose email setup varies.
        # The empty strings are load-bearing - load_dotenv does not override
        # vars already present in the environment, so '' wins over any .env
        # value, while an omitted var would let .env decide the test outcome.
        'EMAIL_MODE': '',
        'EMAIL_HOST': '',
        'EMAIL_FILE_PATH': '',
        **env_overrides,
    }
    return subprocess.run(
        [
            sys.executable,
            '-W',
            'error::django.utils.deprecation.RemovedInDjango2028Warning',
            '-c',
            _PROBE,
        ],
        capture_output=True,
        text=True,
        timeout=60,
        cwd=BACKEND_DIR,
        env=env,
    )


def _probe_output(env_overrides: dict) -> tuple[dict, list[str], str]:
    """Probe output lines for a setup that must succeed.

    Returns (MAILERS, defined deprecated EMAIL_* names, mailer class path).
    """
    result = _probe_result(env_overrides)
    assert result.returncode == 0, f'probe failed:\nstdout: {result.stdout}\nstderr: {result.stderr}'
    mailers, deprecated, mailer_class = result.stdout.strip().splitlines()
    return json.loads(mailers), json.loads(deprecated), mailer_class


class TestEmailModeDispatch(SimpleTestCase):
    def test_file_mode_uses_filebased_backend_with_default_path(self):
        mailers, deprecated, mailer_class = _probe_output({'EMAIL_MODE': 'file'})
        self.assertEqual(mailer_class, _FILEBASED)
        self.assertEqual(
            mailers,
            {
                'default': {
                    'BACKEND': _FILEBASED,
                    'OPTIONS': {'file_path': str(BACKEND_DIR / 'sent-emails')},
                }
            },
        )
        self.assertEqual(deprecated, [])

    def test_file_mode_with_custom_path_uses_it(self):
        mailers, _deprecated, _mailer_class = _probe_output(
            {'EMAIL_MODE': 'file', 'EMAIL_FILE_PATH': '/tmp/sent-emails-custom'}
        )
        self.assertEqual(mailers['default']['OPTIONS']['file_path'], '/tmp/sent-emails-custom')

    def test_console_mode_ignores_email_host(self):
        mailers, deprecated, mailer_class = _probe_output({'EMAIL_MODE': 'console', 'EMAIL_HOST': 'smtp.example.com'})
        self.assertEqual(mailer_class, _CONSOLE)
        self.assertEqual(mailers, {'default': {'BACKEND': _CONSOLE}})
        self.assertEqual(deprecated, [])

    def test_smtp_mode_uses_smtp_backend_and_propagates_host(self):
        mailers, _deprecated, mailer_class = _probe_output({'EMAIL_MODE': 'smtp', 'EMAIL_HOST': 'smtp.example.com'})
        self.assertEqual(mailer_class, _SMTP)
        self.assertEqual(
            mailers['default']['OPTIONS'],
            {
                'host': 'smtp.example.com',
                'port': 587,
                'username': '',
                'password': '',
                'use_tls': True,
            },
        )

    def test_smtp_mode_propagates_the_full_env_cluster(self):
        mailers, _deprecated, _mailer_class = _probe_output(
            {
                'EMAIL_MODE': 'smtp',
                'EMAIL_HOST': 'smtp.example.com',
                'EMAIL_PORT': '465',
                'EMAIL_HOST_USER': 'mailer-user',
                'EMAIL_HOST_PASSWORD': 'mailer-password',
                'EMAIL_USE_TLS': 'false',
            }
        )
        self.assertEqual(
            mailers['default']['OPTIONS'],
            {
                'host': 'smtp.example.com',
                'port': 465,
                'username': 'mailer-user',
                'password': 'mailer-password',
                'use_tls': False,
            },
        )

    def test_uppercase_mode_is_lowercased_before_validation(self):
        mailers, _deprecated, mailer_class = _probe_output({'EMAIL_MODE': 'SMTP', 'EMAIL_HOST': 'smtp.example.com'})
        self.assertEqual(mailer_class, _SMTP)
        self.assertEqual(mailers['default']['OPTIONS']['host'], 'smtp.example.com')

    def test_unset_mode_with_host_uses_smtp_legacy(self):
        mailers, _deprecated, mailer_class = _probe_output({'EMAIL_HOST': 'smtp.example.com'})
        self.assertEqual(mailer_class, _SMTP)
        self.assertEqual(mailers['default']['OPTIONS']['host'], 'smtp.example.com')

    def test_unset_mode_without_host_uses_console_legacy(self):
        mailers, deprecated, mailer_class = _probe_output({})
        self.assertEqual(mailer_class, _CONSOLE)
        self.assertEqual(mailers, {'default': {'BACKEND': _CONSOLE}})
        self.assertEqual(deprecated, [])

    def test_no_deprecated_email_settings_are_defined(self):
        _mailers, deprecated, _mailer_class = _probe_output({})
        self.assertEqual(deprecated, [])

    def test_invalid_mode_fails_the_probe(self):
        result = _probe_result({'EMAIL_MODE': 'fille'})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('EMAIL_MODE', result.stderr)

    def test_smtp_mode_without_host_fails_the_probe(self):
        result = _probe_result({'EMAIL_MODE': 'smtp'})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('EMAIL_HOST', result.stderr)
