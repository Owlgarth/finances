import os
from pathlib import Path

from celery.schedules import crontab
from corsheaders.defaults import default_headers
from django.core.exceptions import ImproperlyConfigured
from dotenv import load_dotenv

from config.utils import get_int_env

load_dotenv()

# Build paths inside the project like this: BASE_DIR / 'subdir'.
BASE_DIR = Path(__file__).resolve().parent.parent

FRONTEND_URL = os.getenv('FRONTEND_URL', 'http://localhost:5173')

TOKEN_MAX_AGE = get_int_env('TOKEN_MAX_AGE', 7 * 24 * 60 * 60)

# Default UI language and number-format style for new users. Values are
# validated against common/languages.json (languages[].code / numberFormats[].code).
DEFAULT_LANGUAGE = os.getenv('DEFAULT_LANGUAGE', 'en')
DEFAULT_NUMBER_FORMAT = os.getenv('DEFAULT_NUMBER_FORMAT', 'en')

# SECURITY WARNING: keep the secret key used in production secret!
SECRET_KEY = os.environ['SECRET_KEY']

# JWT Settings
JWT_SECRET_KEY = os.environ['JWT_SECRET_KEY']
JWT_ALGORITHM = 'HS256'
JWT_ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv('JWT_ACCESS_TOKEN_EXPIRE_MINUTES', 60))  # 1 hour default
JWT_REFRESH_TOKEN_EXPIRE_DAYS = int(os.getenv('JWT_REFRESH_TOKEN_EXPIRE_DAYS', 7))  # 7 days default

# Demo Mode
DEMO_MODE = os.getenv('DEMO_MODE', 'false').lower() == 'true'

# SECURITY WARNING: don't run with debug turned on in production!
DEBUG = os.getenv('DEBUG', 'false').lower() == 'true'

ALLOWED_HOSTS = os.getenv('ALLOWED_HOSTS', '').split(',') if os.getenv('ALLOWED_HOSTS') else []

# Django Ninja manages its own URL routing without trailing slashes
APPEND_SLASH = False

# CORS settings for React frontend
_cors_env = os.getenv('CORS_ALLOWED_ORIGINS', '').strip()
cors_origins = _cors_env.split(',') if _cors_env else []
CSRF_TRUSTED_ORIGINS = cors_origins.copy()
CORS_ALLOWED_ORIGINS = cors_origins
CORS_ALLOW_CREDENTIALS = True
# Extend the library default with our custom request headers. The library
# compares lowercased header names, so the entries here are lowercase.
CORS_ALLOW_HEADERS = list(default_headers) + ['idempotency-key']

# Application definition

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'corsheaders',
    'ninja',
    # Custom apps
    'users',
    'workspaces',
    'currencies',
    'accounts',
    'budgeting',
    'categories',
    'transactions',
    'transfers',
    'planned_transactions',
    'bookmarks',
    'favorites',
    'notifications',
    'reports',
    'core',
]

MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'corsheaders.middleware.CorsMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.locale.LocaleMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

ROOT_URLCONF = 'config.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [BASE_DIR / 'templates'],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'config.wsgi.application'


# Database
# https://docs.djangoproject.com/en/6.0/ref/settings/#databases

DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.postgresql',
        'NAME': os.getenv('POSTGRES_DB', 'budget_tracker'),
        'USER': os.getenv('POSTGRES_USER', 'postgres'),
        'PASSWORD': os.getenv('POSTGRES_PASSWORD', 'postgres'),
        'HOST': os.getenv('POSTGRES_HOST', 'localhost'),
        'PORT': os.getenv('POSTGRES_PORT', '5432'),
    }
}

# Custom user model
AUTH_USER_MODEL = 'users.User'


# Password validation
# https://docs.djangoproject.com/en/6.0/ref/settings/#auth-password-validators

AUTH_PASSWORD_VALIDATORS = [
    {
        'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator',
    },
]


# Internationalization
# https://docs.djangoproject.com/en/6.0/topics/i18n/

LANGUAGE_CODE = 'en-us'

TIME_ZONE = 'UTC'

USE_I18N = True

# Server-rendered API message catalogs. English is the source language
# (msgids); uk/pl catalogs live under locale/<lang>/LC_MESSAGES/. No
# LANGUAGES setting: with none defined Django treats every language
# equally and falls back to LANGUAGE_CODE ('en-us') for unmatched
# Accept-Language headers - the fallback is source English.
LOCALE_PATHS = [BASE_DIR / 'locale']

USE_TZ = True


# Static files (CSS, JavaScript, Images)
# https://docs.djangoproject.com/en/6.0/howto/static-files/

# S3-compatible object storage toggle
USE_S3_STORAGE = os.getenv('USE_S3_STORAGE', 'false').lower() == 'true'

if USE_S3_STORAGE:
    # Internal URL for boto3 API calls (server-side, within Docker network)
    S3_ENDPOINT_URL = os.getenv('S3_ENDPOINT_URL', 'http://localhost:9000')
    # External URL for browser-facing URLs (static files, presigned URLs)
    S3_EXTERNAL_URL = os.getenv('S3_EXTERNAL_URL', S3_ENDPOINT_URL)
    # S3 access credentials
    S3_ACCESS_KEY = os.getenv('S3_ACCESS_KEY', '')
    S3_SECRET_KEY = os.getenv('S3_SECRET_KEY', '')
    # Bucket for Django collectstatic output
    S3_BUCKET_STATIC = os.getenv('S3_BUCKET_STATIC', 'finances-static')
    # Bucket for user-uploaded media files
    S3_BUCKET_MEDIA = os.getenv('S3_BUCKET_MEDIA', 'finances-media')
    # Bucket for application logs
    S3_BUCKET_LOGS = os.getenv('S3_BUCKET_LOGS', 'finances-logs')
    # Include presigned query parameters in media URLs (private access)
    S3_QUERYSTRING_AUTH = True
    # Parse external URL for static file custom domain
    from urllib.parse import urlparse as _urlparse

    _external_url = _urlparse(S3_EXTERNAL_URL)
    if not _external_url.netloc:
        # urlparse treats a scheme-less 'host.tld' as a path with no netloc;
        # re-parse scheme-relative so custom_domain still gets the host.
        _external_url = _urlparse(f'//{S3_EXTERNAL_URL}')
    _external_netloc = _external_url.netloc
    # Browser-facing static URLs must match the external URL's scheme, or HTTPS
    # pages (Django admin) render plain-http asset URLs that browsers block as
    # mixed content. Scheme-less URLs fall back to https: fail toward the
    # browser-safe protocol (matches django-storages' own default).
    _external_scheme = _external_url.scheme or 'https'

    STORAGES = {
        'default': {
            'BACKEND': 'storages.backends.s3.S3Storage',
            'OPTIONS': {
                'endpoint_url': S3_ENDPOINT_URL,
                'access_key': S3_ACCESS_KEY,
                'secret_key': S3_SECRET_KEY,
                'bucket_name': S3_BUCKET_MEDIA,
            },
        },
        'staticfiles': {
            'BACKEND': 'storages.backends.s3.S3Storage',
            'OPTIONS': {
                'endpoint_url': S3_ENDPOINT_URL,
                'access_key': S3_ACCESS_KEY,
                'secret_key': S3_SECRET_KEY,
                'bucket_name': S3_BUCKET_STATIC,
                # Generate browser-accessible URLs using external host (no presigned params)
                'custom_domain': f'{_external_netloc}/{S3_BUCKET_STATIC}',
                'url_protocol': f'{_external_scheme}:',
            },
        },
    }

    STATIC_URL = f'{S3_EXTERNAL_URL}/{S3_BUCKET_STATIC}/'
    MEDIA_URL = f'{S3_EXTERNAL_URL}/{S3_BUCKET_MEDIA}/'
else:
    # Local filesystem storage (default for host-based development)
    STATIC_URL = 'static/'
    STATIC_ROOT = BASE_DIR / 'staticfiles'
    MEDIA_ROOT = BASE_DIR / 'mediafiles'
    MEDIA_URL = 'media/'

# File upload limits
FILE_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024  # 5MB
DATA_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024  # 5MB

# Largest data export file the import accepts. The file arrives as an upload, so
# DATA_UPLOAD_MAX_MEMORY_SIZE does not apply to it.
DATA_IMPORT_MAX_MB = int(os.getenv('DATA_IMPORT_MAX_MB', '200'))

# The released version this build came from; the image build sets it.
APP_VERSION = os.getenv('APP_VERSION', 'dev')

# Workspace limits
WORKSPACE_MAX_MEMBERS = int(os.getenv('WORKSPACE_MAX_MEMBERS', '10'))

# Two-factor authentication
TWO_FACTOR_RECOVERY_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
TWO_FACTOR_RECOVERY_CODE_COUNT = 8
TWO_FACTOR_RECOVERY_CODE_LENGTH = 8
# Independent key for encrypting 2FA secrets (Fernet). Empty = derive from
# SECRET_KEY (legacy behavior); set to a distinct random value to decouple
# key rotation from SECRET_KEY.
TWO_FACTOR_ENCRYPTION_KEY = os.getenv('TWO_FACTOR_ENCRYPTION_KEY', '')

# Number of trusted reverse proxies in front of the API.
# 0 (default) = X-Forwarded-For is ignored entirely and REMOTE_ADDR is used
# (correct for the shipped direct-uvicorn exposure on API_PORT with no proxy).
# Set to 1+ only when deployed behind exactly that many trustworthy proxies;
# get_client_ip() then derives the client IP from the X-Forwarded-For chain.
TRUSTED_PROXY_COUNT = int(os.getenv('TRUSTED_PROXY_COUNT', '0'))

# Rate limiting
# Max registration attempts per IP within the period window
RATE_LIMIT_REGISTER = int(os.getenv('RATE_LIMIT_REGISTER', '5'))
# Time window (seconds) for registration rate limiting
RATE_LIMIT_REGISTER_PERIOD = int(os.getenv('RATE_LIMIT_REGISTER_PERIOD', '60'))
# Max registration attempts per email account within the period window (anti-enumeration:
# caps repeated probes of the same address even when the attacker rotates IPs)
RATE_LIMIT_REGISTER_ACCOUNT = int(os.getenv('RATE_LIMIT_REGISTER_ACCOUNT', '5'))
# Time window (seconds) for per-email registration rate limiting
RATE_LIMIT_REGISTER_ACCOUNT_PERIOD = int(os.getenv('RATE_LIMIT_REGISTER_ACCOUNT_PERIOD', '3600'))
# Max login attempts per IP within the period window
RATE_LIMIT_LOGIN = int(os.getenv('RATE_LIMIT_LOGIN', '10'))
# Time window (seconds) for login rate limiting
RATE_LIMIT_LOGIN_PERIOD = int(os.getenv('RATE_LIMIT_LOGIN_PERIOD', '60'))
# Max login attempts per account (email) within the period window, regardless of source IP
RATE_LIMIT_LOGIN_ACCOUNT = int(os.getenv('RATE_LIMIT_LOGIN_ACCOUNT', '10'))
# Time window (seconds) for per-account login rate limiting
RATE_LIMIT_LOGIN_ACCOUNT_PERIOD = int(os.getenv('RATE_LIMIT_LOGIN_ACCOUNT_PERIOD', '60'))
# Max 2FA verification attempts per IP+user within the period window
RATE_LIMIT_VERIFY_2FA = int(os.getenv('RATE_LIMIT_VERIFY_2FA', '10'))
# Time window (seconds) for 2FA verification rate limiting
RATE_LIMIT_VERIFY_2FA_PERIOD = int(os.getenv('RATE_LIMIT_VERIFY_2FA_PERIOD', '60'))
# Max 2FA verification attempts per user within the period window, regardless of source IP
RATE_LIMIT_VERIFY_2FA_USER = int(os.getenv('RATE_LIMIT_VERIFY_2FA_USER', '10'))
# Time window (seconds) for per-user 2FA verification rate limiting
RATE_LIMIT_VERIFY_2FA_USER_PERIOD = int(os.getenv('RATE_LIMIT_VERIFY_2FA_USER_PERIOD', '900'))
# Max GDPR data export requests per IP within the period window
RATE_LIMIT_DATA_EXPORT = int(os.getenv('RATE_LIMIT_DATA_EXPORT', '3'))
# Time window (seconds) for data export rate limiting
RATE_LIMIT_DATA_EXPORT_PERIOD = int(os.getenv('RATE_LIMIT_DATA_EXPORT_PERIOD', '3600'))
# Max resend-verification requests per IP within the period window
RATE_LIMIT_RESEND_VERIFICATION = int(os.getenv('RATE_LIMIT_RESEND_VERIFICATION', '3'))
# Time window (seconds) for resend-verification rate limiting
RATE_LIMIT_RESEND_VERIFICATION_PERIOD = int(os.getenv('RATE_LIMIT_RESEND_VERIFICATION_PERIOD', '3600'))
# Max forgot-password requests per IP within the period window
RATE_LIMIT_FORGOT_PASSWORD = int(os.getenv('RATE_LIMIT_FORGOT_PASSWORD', '3'))
# Time window (seconds) for forgot-password rate limiting
RATE_LIMIT_FORGOT_PASSWORD_PERIOD = int(os.getenv('RATE_LIMIT_FORGOT_PASSWORD_PERIOD', '3600'))
# Max reset-password requests per IP within the period window
RATE_LIMIT_RESET_PASSWORD = int(os.getenv('RATE_LIMIT_RESET_PASSWORD', '5'))
# Time window (seconds) for reset-password rate limiting
RATE_LIMIT_RESET_PASSWORD_PERIOD = int(os.getenv('RATE_LIMIT_RESET_PASSWORD_PERIOD', '60'))
# Max workspace-invitation accept attempts per IP within the period window (public endpoint)
RATE_LIMIT_INVITATION_ACCEPT = int(os.getenv('RATE_LIMIT_INVITATION_ACCEPT', '5'))
# Time window (seconds) for invitation accept rate limiting
RATE_LIMIT_INVITATION_ACCEPT_PERIOD = int(os.getenv('RATE_LIMIT_INVITATION_ACCEPT_PERIOD', '60'))
# Max accept attempts per invited address within the period window, regardless of source IP
RATE_LIMIT_INVITATION_ACCEPT_ACCOUNT = int(os.getenv('RATE_LIMIT_INVITATION_ACCEPT_ACCOUNT', '5'))
# Time window (seconds) for per-address invitation accept rate limiting
RATE_LIMIT_INVITATION_ACCEPT_ACCOUNT_PERIOD = int(os.getenv('RATE_LIMIT_INVITATION_ACCEPT_ACCOUNT_PERIOD', '3600'))
# Max data-import requests per IP within the period window
RATE_LIMIT_DATA_IMPORT = int(os.getenv('RATE_LIMIT_DATA_IMPORT', '3'))
# Time window (seconds) for data-import rate limiting
RATE_LIMIT_DATA_IMPORT_PERIOD = int(os.getenv('RATE_LIMIT_DATA_IMPORT_PERIOD', '3600'))
# Max public currency catalog requests per IP within the period window (unauthenticated endpoint)
RATE_LIMIT_PUBLIC_CATALOG = int(os.getenv('RATE_LIMIT_PUBLIC_CATALOG', '60'))
# Time window (seconds) for public catalog rate limiting
RATE_LIMIT_PUBLIC_CATALOG_PERIOD = int(os.getenv('RATE_LIMIT_PUBLIC_CATALOG_PERIOD', '60'))
# Max authenticated write requests (POST/PUT/PATCH/DELETE) per user across ALL
# API routers within the period window (global backstop on top of the
# per-endpoint decorators; 0 disables it - the test settings run it disabled)
RATE_LIMIT_AUTH_WRITE = int(os.getenv('RATE_LIMIT_AUTH_WRITE', '120'))
# Time window (seconds) for the per-user authenticated write throttle
RATE_LIMIT_AUTH_WRITE_PERIOD = int(os.getenv('RATE_LIMIT_AUTH_WRITE_PERIOD', '60'))

# Cache configuration (used for rate limiting)
REDIS_URL = os.getenv('REDIS_URL', 'redis://localhost:6379')
CACHES = {
    'default': {
        'BACKEND': 'django.core.cache.backends.redis.RedisCache',
        'LOCATION': REDIS_URL,
    }
}

# Celery configuration
CELERY_BROKER_URL = os.getenv('CELERY_BROKER_URL', 'redis://localhost:6379/0')
CELERY_RESULT_BACKEND = os.getenv('CELERY_RESULT_BACKEND', 'redis://localhost:6379/1')
CELERY_ACCEPT_CONTENT = ['json']
CELERY_TASK_SERIALIZER = 'json'
CELERY_RESULT_SERIALIZER = 'json'
# Run tasks synchronously in the calling process (no worker needed).
# Useful for local debugging. Set to 'true' via env var to enable.
CELERY_TASK_ALWAYS_EAGER = os.getenv('CELERY_TASK_ALWAYS_EAGER', 'false').lower() == 'true'
# Beat and workers must evaluate crontab schedules on the same clock: UTC,
# matching TIME_ZONE / USE_TZ above.
CELERY_TIMEZONE = 'UTC'
# The codebase's first periodic task: nightly materialization of recurring
# rules into planned transactions. 00:05 (not 00:00) keeps it off the exact
# hour boundary. The beat container (docker-compose `beat` service) already
# runs `celery -A config beat --schedule=/tmp/celerybeat-schedule`; this
# setting is what gives it something to schedule.
CELERY_BEAT_SCHEDULE = {
    'generate-recurring-transactions': {
        'task': 'planned_transactions.tasks.generate_recurring_transactions',
        'schedule': crontab(minute=5, hour=0),
    },
    # Every 15 minutes, while the parser answers: queue reads for receipts that waited for
    # it and for reads lost in flight. RESUME_INTERVAL_SECONDS (transactions/receipts.py)
    # equals this interval.
    'resume-waiting-receipts': {
        'task': 'transactions.tasks.resume_waiting_receipts',
        'schedule': crontab(minute='*/15'),
    },
    # Daily sweep of the category-merge undo records: rows past the
    # 24-hour undo window are deleted. 00:30 keeps it off the 00:05
    # recurring-materialization slot.
    'cleanup-category-merges': {
        'task': 'categories.tasks.cleanup_category_merges',
        'schedule': crontab(hour=0, minute=30),
    },
    # Reminders about payments, budgets and balances. A reminder arrives at most
    # this long after its moment; a run that was missed is caught up by the next.
    'send-notifications': {
        'task': 'notifications.tasks.send_notifications',
        'schedule': crontab(minute='*/15'),
    },
}

# Receipt parser service (optional). When PARSER_URL is empty, extraction is
# disabled everywhere: the API reports it off and the UI hides every affordance.
PARSER_URL = os.getenv('PARSER_URL', '').rstrip('/')
PARSER_API_TOKEN = os.getenv('PARSER_API_TOKEN', '')
PARSER_TIMEOUT_SECONDS = float(os.getenv('PARSER_TIMEOUT_SECONDS', '120'))
EXTRACTION_ENABLED = bool(PARSER_URL)

# The parser lives on a host that is only intermittently powered on, so
# "configured but unreachable" is a normal state the UI must be able to show.
# Reachability is probed live and cached briefly - the timeout is short because
# an unreachable host must not stall the config request behind it.
PARSER_HEALTH_TIMEOUT_SECONDS = float(os.getenv('PARSER_HEALTH_TIMEOUT_SECONDS', '3'))
PARSER_HEALTH_CACHE_SECONDS = int(os.getenv('PARSER_HEALTH_CACHE_SECONDS', '30'))

# Queued extractions must survive the parser being down for hours. Defaults give
# roughly 12 hours of exponential backoff (60s doubling, capped at 2h) before an
# attachment is finally marked failed.
PARSER_EXTRACT_MAX_RETRIES = int(os.getenv('PARSER_EXTRACT_MAX_RETRIES', '12'))
PARSER_EXTRACT_RETRY_BACKOFF = int(os.getenv('PARSER_EXTRACT_RETRY_BACKOFF', '60'))
PARSER_EXTRACT_RETRY_BACKOFF_MAX = int(os.getenv('PARSER_EXTRACT_RETRY_BACKOFF_MAX', '7200'))
# Beat queues reads again for receipts left waiting: at most this many per run, oldest
# first. It also widens the in-flight threshold (ReceiptService._inflight_stuck_before).
RECEIPT_RESUME_BATCH_SIZE = int(os.getenv('RECEIPT_RESUME_BATCH_SIZE', '50'))  # oldest first

# Email configuration
# EMAIL_MODE selects the mailer used for all outgoing email - the 'default'
# entry of Django's MAILERS setting. The EMAIL_* settings MAILERS replaces are
# removed in Django 2028, and Django rejects any EMAIL_* setting defined
# alongside MAILERS, so this block must stay the only email configuration.
#   'console' - print emails to stdout (zero-setup development default)
#   'file'    - write each email as a raw .log file under EMAIL_FILE_PATH
#               (default: backend/sent-emails/, created when the mailer is
#               first instantiated)
#   'smtp'    - real delivery; also requires EMAIL_HOST (and optionally
#               EMAIL_PORT, EMAIL_HOST_USER, EMAIL_HOST_PASSWORD, EMAIL_USE_TLS)
# With EMAIL_MODE unset or empty, the legacy auto behavior applies:
# EMAIL_HOST set means smtp; EMAIL_HOST empty means console.
_email_mode = os.getenv('EMAIL_MODE', '').lower()
_email_host = os.getenv('EMAIL_HOST', '')
if not _email_mode:
    _email_mode = 'smtp' if _email_host else 'console'

if _email_mode == 'console':
    MAILERS = {
        'default': {'BACKEND': 'django.core.mail.backends.console.EmailBackend'},
    }
elif _email_mode == 'file':
    # The filebased backend creates the directory when the mailer is
    # instantiated; empty env falls back to the default directory.
    _email_file_path = os.getenv('EMAIL_FILE_PATH', '') or str(BASE_DIR / 'sent-emails')
    MAILERS = {
        'default': {
            'BACKEND': 'django.core.mail.backends.filebased.EmailBackend',
            'OPTIONS': {'file_path': _email_file_path},
        },
    }
elif _email_mode == 'smtp':
    if not _email_host:
        raise ImproperlyConfigured('EMAIL_MODE=smtp requires EMAIL_HOST to be set')
    MAILERS = {
        'default': {
            'BACKEND': 'django.core.mail.backends.smtp.EmailBackend',
            'OPTIONS': {
                'host': _email_host,
                'port': int(os.getenv('EMAIL_PORT', '587')),
                'username': os.getenv('EMAIL_HOST_USER', ''),
                'password': os.getenv('EMAIL_HOST_PASSWORD', ''),
                'use_tls': os.getenv('EMAIL_USE_TLS', 'true').lower() == 'true',
            },
        },
    }
else:
    raise ImproperlyConfigured(
        f'Invalid EMAIL_MODE {_email_mode!r}. Valid values: console, file, smtp, or leave unset.'
    )

DEFAULT_FROM_EMAIL = os.getenv('DEFAULT_FROM_EMAIL', 'noreply@finances.owlgarth.com')

# Legal document operator settings (for privacy policy, terms of service)
# Supports both individuals and companies as data controllers
LEGAL_OPERATOR_NAME = os.getenv('LEGAL_OPERATOR_NAME', 'Your Company Name')
LEGAL_OPERATOR_TYPE = os.getenv('LEGAL_OPERATOR_TYPE', 'company')  # 'individual' or 'company'
LEGAL_CONTACT_EMAIL = os.getenv('LEGAL_CONTACT_EMAIL', 'legal@example.com')
LEGAL_CONTACT_ADDRESS = os.getenv('LEGAL_CONTACT_ADDRESS', '')
LEGAL_JURISDICTION = os.getenv('LEGAL_JURISDICTION', 'Your Jurisdiction')

# Production security settings
if not DEBUG:
    # When fronted by a TLS-terminating reverse proxy (nginx/Caddy/Traefik),
    # the proxy must set X-Forwarded-Proto so Django recognizes the request as HTTPS.
    SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')
    SECURE_SSL_REDIRECT = True
    SECURE_HSTS_SECONDS = 31536000
    SECURE_HSTS_INCLUDE_SUBDOMAINS = True
    SECURE_HSTS_PRELOAD = True
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    SECURE_BROWSER_XSS_FILTER = True
    SECURE_CONTENT_TYPE_NOSNIFF = True
