"""Integration tests for the global authenticated-write throttle.

Unit tests for ``AuthenticatedWriteThrottle`` live in ``test_throttle.py``
(mocked cache); this module drives it through the real URL conf, so every
authenticated write endpoint of every router is covered by the done-criteria
enumeration. The global throttle is disabled in test settings by default -
each test re-enables it with ``override_settings`` (the throttle reads the
limit at call time).
"""

import re

from django.core.cache import cache
from django.test import TestCase, override_settings

from common.tests.mixins import APIClientMixin, AuthMixin
from config.urls import api

UNSAFE_METHODS = frozenset({'POST', 'PUT', 'PATCH', 'DELETE'})


def authenticated_write_endpoints():
    """
    Enumerate (method, url) for every authenticated write operation.

    Walks the routers registered in config/urls.py: an operation is included
    when it has an unsafe method AND an auth callback. Public writes
    (register, login, 2FA, password reset, invitation accept) have no auth
    callback - the global throttle passes them through, so they are excluded
    here and keep their own stricter per-endpoint decorators. Path parameters
    are replaced with a dummy segment (Django Ninja compiles every param to
    the str converter ``[^/]+``, so any non-slash text resolves the URL); the
    throttled request never reaches the handler, so no real object id is
    needed.
    """
    endpoints = []
    for prefix, router in api._routers:
        for path, path_view in router.path_operations.items():
            for operation in path_view.operations:
                methods = [m for m in operation.methods if m in UNSAFE_METHODS]
                if not methods or not operation.auth_callbacks:
                    continue
                route = '/api/' + '/'.join(part.strip('/') for part in (prefix, path) if part.strip('/'))
                concrete = re.sub(r'\{[^}]+\}', '1', route)
                for method in methods:
                    endpoints.append((method, concrete))
    return endpoints


class TestEveryAuthenticatedWriteThrottles(AuthMixin, APIClientMixin, TestCase):
    """Every authenticated write endpoint answers 429 past the global limit."""

    LIMIT = 2

    def _request(self, method, url):
        headers = self.auth_headers()
        if method == 'DELETE':
            self.response = self.client.delete(url, **headers)
        else:
            self.response = getattr(self.client, method.lower())(
                url, data={}, content_type='application/json', **headers
            )
        return self.response

    def test_write_endpoint_answers_429_past_limit(self):
        endpoints = authenticated_write_endpoints()
        # Coverage canary: the walker must find the real write surface
        # (~97 authenticated write operations), not quietly return a
        # short list and pass vacuously.
        self.assertGreaterEqual(len(endpoints), 40)

        for method, url in endpoints:
            with self.subTest(f'{method} {url}'):
                cache.clear()  # fresh per-user bucket per endpoint

                with override_settings(RATE_LIMIT_AUTH_WRITE=self.LIMIT, RATE_LIMIT_AUTH_WRITE_PERIOD=60):
                    for _ in range(self.LIMIT):
                        self._request(method, url)
                        self.assertNotEqual(
                            self.response.status_code,
                            429,
                            f'{method} {url} answered 429 below the configured limit',
                        )

                    self._request(method, url)
                    self.assertStatus(429)
                    # Locale-independent: one uniform 429 body shape across
                    # the global throttle and the per-endpoint decorators.
                    self.assertEqual(set(self.response.json()), {'detail'})


class TestReadsNotThrottled(AuthMixin, APIClientMixin, TestCase):
    """Reads must pass through the global write throttle untouched."""

    def test_reads_pass_under_tiny_limit(self):
        with override_settings(RATE_LIMIT_AUTH_WRITE=1, RATE_LIMIT_AUTH_WRITE_PERIOD=60):
            for _ in range(5):  # far past a limit of 1 - a counted GET would 429
                self.get('/api/workspaces', **self.auth_headers())
                self.assertStatus(200)


class TestAuthEndpointsKeepOwnLimits(AuthMixin, APIClientMixin, TestCase):
    """Endpoints with their own decorators must still fire their own limits."""

    def test_data_export_own_decorator_fires_below_global_limit(self):
        # GET /api/users/me/export is a read for the global throttle (reads
        # pass through), but it keeps its own data_export decorator
        # (RATE_LIMIT_DATA_EXPORT=3 per hour, captured at decoration time).
        with override_settings(RATE_LIMIT_AUTH_WRITE=100, RATE_LIMIT_AUTH_WRITE_PERIOD=60):
            for _ in range(3):
                self.get('/api/users/me/export', **self.auth_headers())
                self.assertNotEqual(self.response.status_code, 429)
            self.get('/api/users/me/export', **self.auth_headers())
            self.assertStatus(429)

        # The decorator's IP-keyed bucket is what filled up, not a global one.
        self.assertIsNotNone(cache.get('ratelimit:data_export:127.0.0.1'))

    def test_public_writes_pass_through_global_throttle(self):
        # Register is unauthenticated: the global throttle must leave it to
        # its own decorators. The throttle runs before body validation, so a
        # 422 (and not a 429) proves the request was never counted.
        with override_settings(RATE_LIMIT_AUTH_WRITE=1, RATE_LIMIT_AUTH_WRITE_PERIOD=60):
            for _ in range(3):  # far past a limit of 1
                self.post('/api/auth/register', {}, **self.auth_headers())
                self.assertNotEqual(self.response.status_code, 429)
