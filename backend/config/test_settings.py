import os
import re

from django.core.exceptions import ImproperlyConfigured

os.environ.setdefault('SECRET_KEY', 'test-secret-key-for-pytest')
os.environ.setdefault('JWT_SECRET_KEY', 'test-jwt-secret-key-for-pytest-suite')
os.environ.setdefault('ALLOWED_HOSTS', 'localhost,127.0.0.1,testserver')
# Tests make plain-http requests against the test server; DEBUG must be true so
# the production security block in settings.py (SECURE_SSL_REDIRECT) stays off -
# with it on, every request 301s to https and the API tests fail. Local runs get
# this from the developer .env; CI has no .env file.
os.environ.setdefault('DEBUG', 'true')

from config.settings import *  # noqa: F403

# dev.sh test defaults to the shared test database, Django's test_<NAME>,
# reused across runs via pytest-django's --reuse-db. A per-run suffix is
# opt-in isolation for concurrent runs (dev.sh test --create-db, or
# DEV_TEST_ISOLATED=1, sets run$$ and drops the database on exit); without
# the variable Django's default test_<NAME> applies. Fail loud on a suffix
# that would not survive as a Postgres identifier rather than crashing
# mid-run on a bad CREATE DATABASE.
TEST_DB_SUFFIX = os.environ.get('TEST_DB_SUFFIX', '')
if TEST_DB_SUFFIX:
    if not re.fullmatch(r'[A-Za-z0-9_-]+', TEST_DB_SUFFIX):
        raise ImproperlyConfigured(f"TEST_DB_SUFFIX accepts only letters, digits, '_' and '-', got {TEST_DB_SUFFIX!r}")
    DATABASES['default']['TEST'] = {  # noqa: F405
        'NAME': f'test_{DATABASES["default"]["NAME"]}_{TEST_DB_SUFFIX}',  # noqa: F405
    }

# Capture sent emails in memory during tests (inspect with mail.outbox).
# MAILERS replaces the deprecated EMAIL_BACKEND surface: Django rejects any
# EMAIL_* setting defined alongside MAILERS, so this override replaces the
# settings-module MAILERS dict wholesale instead of setting EMAIL_BACKEND.
MAILERS = {
    'default': {'BACKEND': 'django.core.mail.backends.locmem.EmailBackend'},
}

# Use local memory cache for tests (no Redis dependency)
CACHES = {
    'default': {
        'BACKEND': 'django.core.cache.backends.locmem.LocMemCache',
        'LOCATION': 'test-cache',
    }
}

# Use local filesystem storage in tests (no S3 dependency)
USE_S3_STORAGE = False

# Disable the global per-user write throttle: unrelated suites hammer write
# endpoints and must never trip a cross-cutting counter. The throttle's own
# tests re-enable it per test via override_settings (the throttle reads the
# limit at call time, so overrides work).
RATE_LIMIT_AUTH_WRITE = 0

# Allow test server in ALLOWED_HOSTS for API tests
if 'testserver' not in ALLOWED_HOSTS:  # noqa: F405
    ALLOWED_HOSTS.append('testserver')  # noqa: F405

# Run Celery tasks synchronously in tests (no worker available)
CELERY_TASK_ALWAYS_EAGER = True
