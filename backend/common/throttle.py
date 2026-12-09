"""Rate limiting decorator for Django Ninja endpoints."""

from functools import wraps

from django.conf import settings
from django.core.cache import cache
from django.utils.translation import gettext as _
from ninja.errors import HttpError
from ninja.throttling import BaseThrottle

from common.utils import get_client_ip


def _atomic_increment(cache_key: str, period: int) -> int:
    """
    Atomically increment a cache counter.

    Uses cache.add() (atomic "create if not exists") to seed the key with TTL,
    then cache.incr() for subsequent increments. The incr fallback to set handles
    the edge case where the key expired between add and incr.
    """
    added = cache.add(cache_key, 1, period)
    if added:
        return 1
    try:
        return cache.incr(cache_key)
    except ValueError:
        cache.set(cache_key, 1, period)
        return 1


def rate_limit(key_prefix: str, limit: int = 10, period: int = 60):
    """
    Simple rate limiter using Django cache.

    Args:
        key_prefix: Unique prefix for this rate limit (e.g., 'login', 'import')
        limit: Maximum number of requests allowed within the period
        period: Time window in seconds

    Usage:
        @router.post('/login')
        @rate_limit('login', limit=10, period=60)
        def login(request, data: LoginIn):
            ...
    """

    def decorator(func):
        @wraps(func)
        def wrapper(request, *args, **kwargs):
            ip = get_client_ip(request) or 'unknown'

            cache_key = f'ratelimit:{key_prefix}:{ip}'
            count = _atomic_increment(cache_key, period)

            if count > limit:
                raise HttpError(429, _('Too many requests. Please try again later.'))

            return func(request, *args, **kwargs)

        return wrapper

    return decorator


def rate_limit_by_key(key_prefix: str, key_extractor, limit: int = 10, period: int = 60):
    """
    Rate limiter using Django cache with a custom key extractor.

    Combines the client IP with a key extracted from the request (e.g. user_id
    from a temp token) so that rotating IPs alone does not bypass the limit.

    Args:
        key_prefix: Unique prefix for this rate limit (e.g., 'verify_2fa')
        key_extractor: Callable(request, *args, **kwargs) -> str
        limit: Maximum number of requests allowed within the period
        period: Time window in seconds
    """

    def decorator(func):
        @wraps(func)
        def wrapper(request, *args, **kwargs):
            key_part = key_extractor(request, *args, **kwargs)
            ip = get_client_ip(request) or 'unknown'

            cache_key = f'ratelimit:{key_prefix}:{ip}:{key_part}'
            count = _atomic_increment(cache_key, period)

            if count > limit:
                raise HttpError(429, _('Too many requests. Please try again later.'))

            return func(request, *args, **kwargs)

        return wrapper

    return decorator


def rate_limit_account(key_prefix: str, key_extractor, limit: int = 10, period: int = 60):
    """
    Rate limiter keyed by an account identifier ONLY (no client IP).

    Use when the protected resource is tied to an account (e.g. login attempts
    for a specific email) and rotating IPs must not reset the counter.

    Tradeoff: because the key excludes the client IP, a third party who knows a
    victim's account identifier can intentionally exhaust the victim's
    allowance (login lockout DoS). Accepted because the window is short
    (seconds-to-minutes) and the alternative — IP-only keys — is bypassable via
    X-Forwarded-For spoofing or IP rotation. Combine with an IP-keyed limit
    where both dimensions matter.

    Args:
        key_prefix: Unique prefix for this rate limit (e.g., 'login_account')
        key_extractor: Callable(request, *args, **kwargs) -> str
        limit: Maximum number of requests allowed within the period
        period: Time window in seconds
    """

    def decorator(func):
        @wraps(func)
        def wrapper(request, *args, **kwargs):
            key_part = key_extractor(request, *args, **kwargs)

            cache_key = f'ratelimit:{key_prefix}:{key_part}'
            count = _atomic_increment(cache_key, period)

            if count > limit:
                raise HttpError(429, _('Too many requests. Please try again later.'))

            return func(request, *args, **kwargs)

        return wrapper

    return decorator


_UNSAFE_METHODS = frozenset({'POST', 'PUT', 'PATCH', 'DELETE'})


class AuthenticatedWriteThrottle(BaseThrottle):
    """
    Global per-user throttle for authenticated write requests.

    Registered as the NinjaAPI default throttle (config/urls.py), so ninja
    attaches it to every operation of every router. Django Ninja runs
    throttling after operation authentication and before request-body
    validation (Operation._run_checks), which gives the exact surface:

    - reads (GET/HEAD/OPTIONS) pass through unthrottled,
    - requests without an authenticated user pass through too - the public
      writes (register, login, 2FA, password reset, invitation accept) stay
      covered by their own stricter per-endpoint decorators,
    - every authenticated POST/PUT/PATCH/DELETE shares ONE bucket per user
      across all routers.

    Uses the atomic cache increment (_atomic_increment) - never a get/set
    pair - keyed by the user id only, so IP rotation or X-Forwarded-For
    spoofing cannot reset the counter. The limit is read from settings at
    call time; a limit of 0 or less disables the throttle (test settings
    run disabled so unrelated suites never trip a cross-cutting counter).
    """

    def allow_request(self, request) -> bool:
        if request.method.upper() not in _UNSAFE_METHODS:
            return True

        user = getattr(request, 'auth', None)
        user_id = getattr(user, 'pk', None)
        if user_id is None:
            return True

        limit = settings.RATE_LIMIT_AUTH_WRITE
        if limit <= 0:
            return True
        period = settings.RATE_LIMIT_AUTH_WRITE_PERIOD

        count = _atomic_increment(f'ratelimit:auth_write:{user_id}', period)
        return count <= limit


def validate_file_size(file, max_size_mb: int = 5):
    """
    Validate uploaded file size.

    Args:
        file: The uploaded file object
        max_size_mb: Maximum file size in megabytes

    Raises:
        HttpError: If file exceeds the maximum size
    """
    max_size_bytes = max_size_mb * 1024 * 1024
    if file.size > max_size_bytes:
        raise HttpError(400, _('File too large. Maximum %(max)sMB allowed.') % {'max': max_size_mb})
