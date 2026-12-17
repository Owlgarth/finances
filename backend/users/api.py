"""Django-Ninja API endpoints for user management."""

import json
from typing import Literal

from django.conf import settings
from django.http import HttpResponse
from django.utils.translation import gettext as _
from ninja import Router, Status

from common.auth import JWTAuth, user_to_schema
from common.json_encoder import GDPREncoder
from common.throttle import rate_limit
from common.utils import get_client_ip
from core.schemas import (
    AccountDeleteCheckOut,
    AccountDeleteIn,
    AccountDeleteOut,
    AccountResetIn,
    AccountResetOut,
    ConsentIn,
    ConsentOut,
    ConsentStatusOut,
    DetailOut,
    FullImportIn,
    ImportResultOut,
    LegacyImportIn,
    LegacyImportResultOut,
    MessageOut,
    TwoFADisableIn,
    TwoFARegenerateIn,
    TwoFARegenerateOut,
    TwoFASetupOut,
    TwoFAStatusOut,
    TwoFAVerifySetupIn,
    TwoFAVerifySetupOut,
    UserOut,
    UserPasswordUpdate,
    UserPreferencesOut,
    UserPreferencesUpdate,
    UserUpdate,
)
from users import services
from users.two_factor import TwoFactorService

router = Router(tags=['Users'])

ConsentTypeLiteral = Literal['terms_of_service', 'privacy_policy']


@router.get('/me', auth=JWTAuth(), response={200: UserOut, 401: DetailOut})
def get_me(request):
    """Get current authenticated user's information."""
    return Status(200, user_to_schema(request.auth))


@router.patch('/me', auth=JWTAuth(), response={200: UserOut, 401: DetailOut})
def update_me(request, data: UserUpdate):
    """Update current user's profile information."""
    user = services.UserService.update_profile(request.auth, data)
    return Status(200, user_to_schema(user))


@router.put('/me/password', auth=JWTAuth(), response={200: MessageOut, 400: DetailOut, 401: DetailOut})
def update_my_password(request, data: UserPasswordUpdate):
    """
    Change current user's password.

    User must provide current password to set new password.
    """
    services.UserService.change_password(request.auth, data.current_password, data.new_password)
    return Status(200, {'message': _('Password updated successfully')})


@router.get('/me/preferences', auth=JWTAuth(), response={200: UserPreferencesOut, 401: DetailOut})
def get_preferences(request):
    """Get current user's preferences."""
    preferences = services.UserService.get_or_create_preferences(request.auth)
    return Status(
        200,
        {
            'calendar_start_day': preferences.calendar_start_day,
            'font_family': preferences.font_family,
            'language': preferences.language,
            'number_format': preferences.number_format,
            'bookmark_visible_limit': preferences.bookmark_visible_limit,
            'theme': preferences.theme,
            'start_page': preferences.start_page,
            'density': preferences.density,
        },
    )


@router.patch('/me/preferences', auth=JWTAuth(), response={200: UserPreferencesOut, 400: DetailOut, 401: DetailOut})
def update_preferences(request, data: UserPreferencesUpdate):
    """Update current user's preferences.

    Returns 400 with a translated detail when a provided value fails
    semantic validation (registry membership, the calendar_start_day
    range, the bookmark_visible_limit allowlist, or the theme,
    start_page and density choice sets); wrong-typed payloads are
    rejected by the schema with 422.
    """
    preferences = services.UserService.update_preferences(request.auth, data)
    return Status(
        200,
        {
            'calendar_start_day': preferences.calendar_start_day,
            'font_family': preferences.font_family,
            'language': preferences.language,
            'number_format': preferences.number_format,
            'bookmark_visible_limit': preferences.bookmark_visible_limit,
            'theme': preferences.theme,
            'start_page': preferences.start_page,
            'density': preferences.density,
        },
    )


@router.get('/me/consents', auth=JWTAuth(), response={200: list[ConsentOut], 401: DetailOut})
def list_consents(request):
    """List all active consents for the current user."""
    return Status(200, services.UserService.get_active_consents(request.auth))


@router.post('/me/consents', auth=JWTAuth(), response={201: ConsentOut, 401: DetailOut})
def grant_consent(request, data: ConsentIn):
    """Record a new consent (e.g., after accepting updated terms)."""
    ip = get_client_ip(request)
    consent = services.UserService.record_consent(request.auth, data.consent_type, data.version, ip)
    return Status(201, consent)


@router.get('/me/consent-status', auth=JWTAuth(), response={200: ConsentStatusOut, 401: DetailOut})
def get_consent_status(request):
    """
    Check whether the user's active consents match the current document versions.

    Returns needs_reconsent=True when the user must re-accept updated terms or
    privacy policy before continuing to use the application.
    """
    return Status(200, services.UserService.get_consent_status(request.auth))


@router.delete(
    '/me/consents/{consent_type}', auth=JWTAuth(), response={200: ConsentOut, 401: DetailOut, 404: DetailOut}
)
def withdraw_consent(request, consent_type: ConsentTypeLiteral):
    """Withdraw consent of a specific type."""
    consent = services.UserService.withdraw_consent(request.auth, consent_type)
    return Status(200, consent)


@router.get('/me/deletion-check', auth=JWTAuth(), response={200: AccountDeleteCheckOut, 401: DetailOut})
def check_account_deletion(request):
    """
    Pre-check what would happen if the user deletes their account.

    Returns information about:
    - Whether deletion is possible (blocked if user owns shared workspaces)
    - Which workspaces would be deleted
    - How many records would be affected

    Use this to show a confirmation dialog before actual deletion.
    """
    result = services.UserService.check_deletion(request.auth)
    return Status(200, result)


@router.delete('/me', auth=JWTAuth(), response={200: AccountDeleteOut, 400: DetailOut, 401: DetailOut})
def delete_account(request, data: AccountDeleteIn):
    """
    Permanently delete the user's account and all associated data.

    This action is IRREVERSIBLE. Requires password confirmation.

    Solo-owned workspaces are fully deleted. Memberships in other users'
    workspaces are removed (but the workspaces and their data remain).
    """
    result = services.UserService.delete_account(request.auth, data.password)
    return Status(
        200,
        {
            'message': _('Account and all associated data deleted successfully.'),
            'deleted_workspaces': result['deleted_workspaces'],
        },
    )


@router.post('/me/reset', auth=JWTAuth(), response={200: AccountResetOut, 400: DetailOut, 401: DetailOut})
def reset_account(request, data: AccountResetIn):
    """
    Reset the account to a fresh post-registration state.

    Deletes all workspaces the user owns and their data (IRREVERSIBLE), keeps
    the user account, credentials, preferences and other member users, then
    creates a fresh default workspace. Requires password confirmation.
    """
    result = services.UserService.reset_account(
        request.auth,
        data.password,
        data.workspace_name,
        currency_codes=data.currency_codes,
        confirm_shared=data.confirm_shared,
    )
    return Status(
        200,
        {
            'message': _('Account reset. A fresh workspace is ready.'),
            'deleted_workspaces': result['deleted_workspaces'],
            'workspace_id': result['workspace_id'],
            'workspace_name': result['workspace_name'],
        },
    )


@router.get('/me/export', auth=JWTAuth(), response={401: DetailOut, 429: DetailOut})
@rate_limit('data_export', limit=settings.RATE_LIMIT_DATA_EXPORT, period=settings.RATE_LIMIT_DATA_EXPORT_PERIOD)
def export_my_data(request):
    """
    Export all personal data as a JSON file (GDPR Articles 15 & 20).

    Downloads a comprehensive JSON file containing the user's profile,
    preferences, consent records, and all financial data across all workspaces.
    Returns a plain HttpResponse (no Ninja 200 schema) - only error status
    codes are declared. Status codes: 200 file bytes, 401 invalid or expired
    token, 429 rate limit exceeded (3 exports per hour).
    """
    export_data = services.UserService.export_all_data(request.auth)

    response = HttpResponse(
        json.dumps(export_data, indent=2, cls=GDPREncoder, ensure_ascii=False),
        content_type='application/json; charset=utf-8',
    )
    response['Content-Disposition'] = f'attachment; filename="owlgarth_finances_data_export_{request.auth.id}.json"'
    return response


@router.post(
    '/me/import', auth=JWTAuth(), response={200: ImportResultOut, 400: DetailOut, 401: DetailOut, 429: DetailOut}
)
@rate_limit('data_import', limit=settings.RATE_LIMIT_DATA_IMPORT, period=settings.RATE_LIMIT_DATA_IMPORT_PERIOD)
def import_my_data(request, data: FullImportIn):
    """
    Import all data from GDPR export.

    Restores workspaces, accounts, periods, and all financial records.
    Rate limited to 3 imports per hour.
    """
    result = services.UserService.import_all_data(request.auth, data)
    return Status(200, result)


@router.post(
    '/import-legacy',
    auth=JWTAuth(),
    response={200: LegacyImportResultOut, 400: DetailOut, 401: DetailOut, 429: DetailOut},
)
@rate_limit('data_import', limit=settings.RATE_LIMIT_DATA_IMPORT, period=settings.RATE_LIMIT_DATA_IMPORT_PERIOD)
def import_legacy_data(request, data: LegacyImportIn):
    """
    Import data from an old-format (v1/v2) Denarly export.

    Converts the pre-redesign export into the account-based model (accounts,
    budgets, categories, transactions, transfers) and returns a verification
    report with per-currency balance checks and deduplicated exchange
    transactions. Rate limited like the standard import.
    """
    from users.legacy_import import LegacyImportService

    result = LegacyImportService.import_legacy(request.auth, data.data, data.conflict_strategy)
    return Status(200, result)


@router.get('/me/2fa', auth=JWTAuth(), response={200: TwoFAStatusOut, 401: DetailOut})
def get_2fa_status(request):
    return Status(200, TwoFactorService.get_status(request.auth))


@router.post('/me/2fa/setup', auth=JWTAuth(), response={200: TwoFASetupOut, 400: DetailOut, 401: DetailOut})
def setup_2fa(request):
    return Status(200, TwoFactorService.setup(request.auth))


@router.post(
    '/me/2fa/verify-setup',
    auth=JWTAuth(),
    response={200: TwoFAVerifySetupOut, 400: DetailOut, 401: DetailOut, 404: DetailOut},
)
def verify_setup_2fa(request, data: TwoFAVerifySetupIn):
    return Status(200, TwoFactorService.verify_and_enable(request.auth, data.code))


@router.post(
    '/me/2fa/disable', auth=JWTAuth(), response={200: MessageOut, 400: DetailOut, 401: DetailOut, 404: DetailOut}
)
def disable_2fa(request, data: TwoFADisableIn):
    TwoFactorService.disable(request.auth, data.password)
    return Status(200, {'message': _('Two-factor authentication has been disabled')})


@router.post(
    '/me/2fa/regenerate-codes',
    auth=JWTAuth(),
    response={200: TwoFARegenerateOut, 400: DetailOut, 401: DetailOut, 404: DetailOut},
)
def regenerate_2fa_codes(request, data: TwoFARegenerateIn):
    return Status(200, TwoFactorService.regenerate_codes(request.auth, data.password))
