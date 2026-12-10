"""Tests for rate limiting and file validation utilities."""

from unittest.mock import MagicMock, call, patch

from django.test import RequestFactory, SimpleTestCase, override_settings
from ninja.errors import HttpError

from common.throttle import AuthenticatedWriteThrottle, rate_limit, rate_limit_account, validate_file_size


class TestRateLimit(SimpleTestCase):
    """Tests for the rate_limit decorator."""

    def setUp(self):
        self.factory = RequestFactory()

    @patch('common.throttle.cache')
    def test_allows_requests_under_limit(self, mock_cache):
        """Requests under the limit should be allowed."""
        mock_cache.add.return_value = False
        mock_cache.incr.return_value = 5

        @rate_limit('test', limit=10, period=60)
        def test_view(request):
            return 'success'

        request = self.factory.get('/')
        request.META['REMOTE_ADDR'] = '127.0.0.1'

        result = test_view(request)
        self.assertEqual(result, 'success')

    @patch('common.throttle.cache')
    def test_allows_first_request(self, mock_cache):
        """First request (cache.add succeeds) should be allowed."""
        mock_cache.add.return_value = True

        @rate_limit('test', limit=10, period=60)
        def test_view(request):
            return 'success'

        request = self.factory.get('/')
        request.META['REMOTE_ADDR'] = '127.0.0.1'

        result = test_view(request)
        self.assertEqual(result, 'success')
        mock_cache.add.assert_called_once_with('ratelimit:test:127.0.0.1', 1, 60)

    @patch('common.throttle.cache')
    def test_blocks_requests_over_limit(self, mock_cache):
        """Requests over the limit should be blocked with 429."""
        mock_cache.add.return_value = False
        mock_cache.incr.return_value = 11

        @rate_limit('test', limit=10, period=60)
        def test_view(request):
            return 'success'

        request = self.factory.get('/')
        request.META['REMOTE_ADDR'] = '127.0.0.1'

        with self.assertRaises(HttpError) as context:
            test_view(request)

        self.assertEqual(context.exception.status_code, 429)
        # Locale-independent: the throttle message is gettext-translated; pin a
        # present message, not the English msgid text.
        self.assertTrue(context.exception.message)

    @patch('common.throttle.cache')
    def test_allows_request_at_exact_limit(self, mock_cache):
        """Request at exactly the limit should be allowed."""
        mock_cache.add.return_value = False
        mock_cache.incr.return_value = 10

        @rate_limit('test', limit=10, period=60)
        def test_view(request):
            return 'success'

        request = self.factory.get('/')
        request.META['REMOTE_ADDR'] = '127.0.0.1'

        result = test_view(request)
        self.assertEqual(result, 'success')

    @patch('common.throttle.cache')
    def test_handles_incr_value_error_fallback(self, mock_cache):
        """Should fall back to cache.set when incr raises ValueError (key expired)."""
        mock_cache.add.return_value = False
        mock_cache.incr.side_effect = ValueError

        @rate_limit('test', limit=10, period=60)
        def test_view(request):
            return 'success'

        request = self.factory.get('/')
        request.META['REMOTE_ADDR'] = '127.0.0.1'

        result = test_view(request)
        self.assertEqual(result, 'success')
        mock_cache.set.assert_called_once_with('ratelimit:test:127.0.0.1', 1, 60)

    @patch('common.throttle.cache')
    def test_uses_correct_cache_key(self, mock_cache):
        """Cache key should include prefix and IP."""
        mock_cache.add.return_value = True

        @rate_limit('login', limit=10, period=60)
        def test_view(request):
            return 'success'

        request = self.factory.get('/')
        request.META['REMOTE_ADDR'] = '192.168.1.1'

        test_view(request)

        mock_cache.add.assert_called_with('ratelimit:login:192.168.1.1', 1, 60)

    @patch('common.throttle.cache')
    def test_ignores_x_forwarded_for_by_default(self, mock_cache):
        """X-Forwarded-For must be ignored when TRUSTED_PROXY_COUNT=0 (default)."""
        mock_cache.add.return_value = True

        @rate_limit('test', limit=10, period=60)
        def test_view(request):
            return 'success'

        request = self.factory.get('/')
        request.META['HTTP_X_FORWARDED_FOR'] = '10.0.0.1, 192.168.1.1'
        request.META['REMOTE_ADDR'] = '127.0.0.1'

        test_view(request)

        mock_cache.add.assert_called_with('ratelimit:test:127.0.0.1', 1, 60)

    @patch('common.throttle.cache')
    @override_settings(TRUSTED_PROXY_COUNT=1)
    def test_uses_x_forwarded_for_last_entry_behind_one_proxy(self, mock_cache):
        """With one trusted proxy, the client is the last XFF entry (appended by the proxy)."""
        mock_cache.add.return_value = True

        @rate_limit('test', limit=10, period=60)
        def test_view(request):
            return 'success'

        request = self.factory.get('/')
        request.META['HTTP_X_FORWARDED_FOR'] = '10.0.0.1, 192.168.1.1'
        request.META['REMOTE_ADDR'] = '127.0.0.1'

        test_view(request)

        mock_cache.add.assert_called_with('ratelimit:test:192.168.1.1', 1, 60)


class TestRateLimitAccount(SimpleTestCase):
    """Tests for the rate_limit_account decorator."""

    def setUp(self):
        self.factory = RequestFactory()

    @patch('common.throttle.cache')
    def test_cache_key_excludes_ip(self, mock_cache):
        """Cache key must contain prefix and key part only - no client IP."""
        mock_cache.add.return_value = True

        @rate_limit_account('login_account', lambda request: 'user@example.com', limit=5, period=60)
        def test_view(request):
            return 'success'

        request = self.factory.get('/')
        request.META['REMOTE_ADDR'] = '203.0.113.10'

        test_view(request)

        mock_cache.add.assert_called_once_with('ratelimit:login_account:user@example.com', 1, 60)

    @patch('common.throttle.cache')
    def test_limit_enforced_per_key_independent_of_ip(self, mock_cache):
        """Rotating the client IP must not reset the counter for the same key."""
        mock_cache.add.return_value = False
        mock_cache.incr.return_value = 6  # over the limit of 5

        @rate_limit_account('login_account', lambda request: 'user@example.com', limit=5, period=60)
        def test_view(request):
            return 'success'

        for ip in ('203.0.113.10', '198.51.100.7', '192.0.2.99'):
            request = self.factory.get('/')
            request.META['REMOTE_ADDR'] = ip
            with self.assertRaises(HttpError) as context:
                test_view(request)
            self.assertEqual(context.exception.status_code, 429)
            # Locale-independent: the throttle message is gettext-translated;
            # pin a present message, not the English msgid text.
            self.assertTrue(context.exception.message)

    @patch('common.throttle.cache')
    def test_different_keys_get_independent_counters(self, mock_cache):
        """Separate key parts must not share a bucket."""
        mock_cache.add.return_value = True

        @rate_limit_account('login_account', lambda request: request.META.get('HTTP_X_ACCOUNT'), limit=5, period=60)
        def test_view(request):
            return 'success'

        for account in ('a@example.com', 'b@example.com'):
            request = self.factory.get('/')
            request.META['HTTP_X_ACCOUNT'] = account
            self.assertEqual(test_view(request), 'success')

        mock_cache.add.assert_has_calls(
            [
                call('ratelimit:login_account:a@example.com', 1, 60),
                call('ratelimit:login_account:b@example.com', 1, 60),
            ]
        )


@override_settings(RATE_LIMIT_AUTH_WRITE=120, RATE_LIMIT_AUTH_WRITE_PERIOD=60)
class TestAuthenticatedWriteThrottle(SimpleTestCase):
    """
    Tests for the AuthenticatedWriteThrottle (global per-user write limit).

    The class override re-enables the throttle: test settings disable it by
    default (RATE_LIMIT_AUTH_WRITE=0) so unrelated suites never trip it, and
    a disabled throttle would let the block/key assertions pass vacuously.
    """

    def setUp(self):
        self.factory = RequestFactory()
        self.throttle = AuthenticatedWriteThrottle()

    def _request(self, method='post', with_user=True):
        request = getattr(self.factory, method)('/')
        request.META['REMOTE_ADDR'] = '127.0.0.1'
        if with_user:
            request.auth = MagicMock(pk=42)
        return request

    @patch('common.throttle.cache')
    def test_read_methods_pass_without_cache_touch(self, mock_cache):
        """GET/HEAD/OPTIONS must never be counted, whatever the cache holds."""
        for method in ('get', 'head', 'options'):
            self.assertTrue(self.throttle.allow_request(self._request(method)))
        mock_cache.add.assert_not_called()
        mock_cache.incr.assert_not_called()

    @patch('common.throttle.cache')
    def test_unauthenticated_write_passes_through(self, mock_cache):
        """No request.auth (public writes) must not be counted."""
        self.assertTrue(self.throttle.allow_request(self._request(with_user=False)))
        mock_cache.add.assert_not_called()
        mock_cache.incr.assert_not_called()

    @patch('common.throttle.cache')
    def test_cache_key_is_user_id_only(self, mock_cache):
        """Cache key must contain prefix and user id - no client IP component."""
        mock_cache.add.return_value = True

        request = self._request()
        request.META['REMOTE_ADDR'] = '203.0.113.10'

        self.assertTrue(self.throttle.allow_request(request))

        mock_cache.add.assert_called_once_with('ratelimit:auth_write:42', 1, 60)

    @patch('common.throttle.cache')
    def test_blocks_over_limit(self, mock_cache):
        """Count above the limit must not be allowed."""
        mock_cache.add.return_value = False
        mock_cache.incr.return_value = 121  # over the default limit of 120

        self.assertFalse(self.throttle.allow_request(self._request()))

    @patch('common.throttle.cache')
    def test_allows_at_exact_limit(self, mock_cache):
        """Count exactly AT the limit must be allowed (block only above it)."""
        mock_cache.add.return_value = False
        mock_cache.incr.return_value = 120

        self.assertTrue(self.throttle.allow_request(self._request()))

    @patch('common.throttle.cache')
    def test_disabled_when_limit_zero(self, mock_cache):
        """A limit of 0 disables the throttle entirely (test settings default)."""
        with override_settings(RATE_LIMIT_AUTH_WRITE=0):
            self.assertTrue(self.throttle.allow_request(self._request()))
        mock_cache.add.assert_not_called()
        mock_cache.incr.assert_not_called()

    @patch('common.throttle.cache')
    def test_reads_settings_at_call_time(self, mock_cache):
        """Limit and period come from settings per request, so override_settings works."""
        mock_cache.add.return_value = True

        with override_settings(RATE_LIMIT_AUTH_WRITE=5, RATE_LIMIT_AUTH_WRITE_PERIOD=30):
            self.assertTrue(self.throttle.allow_request(self._request()))

        mock_cache.add.assert_called_once_with('ratelimit:auth_write:42', 1, 30)


class TestValidateFileSize(SimpleTestCase):
    """Tests for the validate_file_size function."""

    def test_allows_small_file(self):
        """Files under the limit should be allowed."""
        file = MagicMock()
        file.size = 1 * 1024 * 1024  # 1MB

        validate_file_size(file, max_size_mb=5)

    def test_allows_file_at_limit(self):
        """Files exactly at the limit should be allowed."""
        file = MagicMock()
        file.size = 5 * 1024 * 1024  # 5MB

        validate_file_size(file, max_size_mb=5)

    def test_blocks_file_over_limit(self):
        """Files over the limit should be blocked with 400."""
        file = MagicMock()
        file.size = 6 * 1024 * 1024  # 6MB

        with self.assertRaises(HttpError) as context:
            validate_file_size(file, max_size_mb=5)

        self.assertEqual(context.exception.status_code, 400)
        # Locale-independent: the size-cap message is gettext-translated; the
        # interpolated %(max)s value survives every catalog.
        self.assertTrue(context.exception.message)
        self.assertIn('5MB', str(context.exception))

    def test_custom_max_size(self):
        """Should respect custom max size parameter."""
        file = MagicMock()
        file.size = 2 * 1024 * 1024  # 2MB

        with self.assertRaises(HttpError) as context:
            validate_file_size(file, max_size_mb=1)

        self.assertIn('1MB', str(context.exception))
