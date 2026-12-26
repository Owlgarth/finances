"""Business logic for the users app."""

import random
import time
from datetime import datetime
from datetime import time as time_of_day
from decimal import Decimal, InvalidOperation
from zoneinfo import available_timezones

from django.conf import settings
from django.contrib.auth.tokens import default_token_generator
from django.db import IntegrityError
from django.db import transaction as db_transaction
from django.utils import timezone
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode
from django.utils.translation import gettext as _

from accounts.models import Account
from bookmarks.models import Bookmark, BookmarkKind
from common.email import EmailService
from common.exceptions import ValidationError
from common.fonts import DEFAULT_FONT, FONT_CODES
from common.languages import LANGUAGE_CODES, NUMBER_FORMAT_CODES
from common.services.base import delete_workspace_financial_records
from common.tokens import (
    generate_email_change_token,
    generate_verification_token,
    verify_email_change_token,
    verify_verification_token,
)
from core.legal import get_privacy, get_terms
from core.schemas import UserPreferencesUpdate, UserUpdate
from favorites.models import FavoriteType, TransactionFavorite
from notifications.models import NotificationSettings
from notifications.rules import normalize_rules
from planned_transactions.exceptions import RecurringTransactionMaterializeAllLimitError
from planned_transactions.models import PlannedTransaction, RecurringTransaction
from planned_transactions.services import RecurringTransactionService
from transactions.attachments import AttachmentService
from transactions.models import Transaction, TransactionItem
from transactions.receipts import ReceiptService
from transfers.models import Transfer
from users.exceptions import (
    UserAlreadyVerifiedError,
    UserConsentNotFoundError,
    UserDeletionBlockedError,
    UserEmailAlreadyInUseError,
    UserInvalidConsentTypeError,
    UserInvalidEmailChangeTokenError,
    UserInvalidPasswordError,
    UserInvalidVerificationTokenError,
    UserSameEmailError,
)
from users.models import (
    ConsentType,
    DensityChoices,
    StartPageChoices,
    ThemeChoices,
    User,
    UserConsent,
    UserPreferences,
    UserTwoFactor,
    WeekdayChoices,
)
from workspaces.models import Role, UserWorkspaceSettings, Workspace, WorkspaceMember

# Sidebar/More-menu bookmark cap allowlist (0 = show all). Mirrored on the
# wire by UserService.update_preferences; the model default is 5.
BOOKMARK_VISIBLE_LIMITS = (0, 3, 5, 8)

# The one export format this build writes and reads. Raise it with every change
# to the exported keys or their meaning: import_all_data accepts exactly this
# number, so the importer never carries fallbacks for older files.
EXPORT_VERSION = 8

# Valid enum values for the import's planned/recurring guards. Plain
# tuples on purpose: tuple membership scans with ==, so a hand-edited
# list/dict value is compared, never hashed - dict()/set() membership would
# TypeError inside the atomic import and roll back the whole file.
_IMPORT_PLANNED_TYPE_VALUES = tuple(value for value, _label in PlannedTransaction.TYPE_CHOICES)
_IMPORT_PLANNED_STATUS_VALUES = tuple(value for value, _label in PlannedTransaction.STATUS_CHOICES)
_IMPORT_RECURRING_TYPE_VALUES = tuple(value for value, _label in RecurringTransaction.TYPE_CHOICES)
_IMPORT_TRANSACTION_TYPE_VALUES = tuple(value for value, _label in Transaction.TYPE_CHOICES)


class UserService:
    @staticmethod
    def get_or_create_preferences(user: User) -> UserPreferences:
        """Get or create user preferences."""
        preferences, _ = UserPreferences.objects.get_or_create(
            user=user,
            defaults={
                'calendar_start_day': WeekdayChoices.MONDAY,
                'font_family': DEFAULT_FONT,
                'language': settings.DEFAULT_LANGUAGE,
                'number_format': settings.DEFAULT_NUMBER_FORMAT,
            },
        )
        if preferences.font_family not in FONT_CODES:
            preferences.font_family = DEFAULT_FONT
            preferences.save(update_fields=['font_family'])
        return preferences

    @staticmethod
    def update_preferences(user: User, data: UserPreferencesUpdate) -> UserPreferences:
        """Update user preferences with validation.

        Semantic validation lives here (not in the Pydantic schema) so every
        check raises the same translated 400; wrong-typed payloads are still
        rejected by the schema layer with 422. Validation runs BEFORE
        get_or_create so a rejected request never creates a row.
        """
        if data.calendar_start_day is not None and data.calendar_start_day not in WeekdayChoices.values:
            raise ValidationError(_('calendar_start_day must be between 1 and 7'))
        if data.font_family is not None and data.font_family not in FONT_CODES:
            raise ValidationError(_('font_family must be one of: %(fonts)s') % {'fonts': ', '.join(FONT_CODES)})
        if data.language is not None and data.language not in LANGUAGE_CODES:
            raise ValidationError(_('language must be one of: %(codes)s') % {'codes': ', '.join(LANGUAGE_CODES)})
        if data.number_format is not None and data.number_format not in NUMBER_FORMAT_CODES:
            raise ValidationError(
                _('number_format must be one of: %(codes)s') % {'codes': ', '.join(NUMBER_FORMAT_CODES)}
            )
        if data.bookmark_visible_limit is not None and data.bookmark_visible_limit not in BOOKMARK_VISIBLE_LIMITS:
            raise ValidationError(
                _('bookmark_visible_limit must be one of: %(limits)s')
                % {'limits': ', '.join(str(limit) for limit in BOOKMARK_VISIBLE_LIMITS)}
            )
        if data.theme is not None and data.theme not in ThemeChoices.values:
            raise ValidationError(_('theme must be one of: %(values)s') % {'values': ', '.join(ThemeChoices.values)})
        if data.start_page is not None and data.start_page not in StartPageChoices.values:
            raise ValidationError(
                _('start_page must be one of: %(values)s') % {'values': ', '.join(StartPageChoices.values)}
            )
        if data.density is not None and data.density not in DensityChoices.values:
            raise ValidationError(
                _('density must be one of: %(values)s') % {'values': ', '.join(DensityChoices.values)}
            )

        preferences = UserService.get_or_create_preferences(user)

        if data.calendar_start_day is not None:
            preferences.calendar_start_day = data.calendar_start_day

        if data.font_family is not None:
            preferences.font_family = data.font_family

        if data.language is not None:
            preferences.language = data.language

        if data.number_format is not None:
            preferences.number_format = data.number_format

        if data.bookmark_visible_limit is not None:
            preferences.bookmark_visible_limit = data.bookmark_visible_limit

        if data.theme is not None:
            preferences.theme = data.theme

        if data.start_page is not None:
            preferences.start_page = data.start_page

        if data.density is not None:
            preferences.density = data.density

        if data.tutorial_seen is not None:
            preferences.tutorial_seen = data.tutorial_seen

        preferences.save()
        return preferences

    @staticmethod
    def update_profile(user: User, data: UserUpdate) -> User:
        """Update user profile information."""
        if data.full_name is not None:
            user.full_name = data.full_name
        if data.is_active is not None:
            user.is_active = data.is_active

        user.save()
        return user

    @staticmethod
    def reset_password(user: User, new_password: str) -> None:
        """Reset user password (after token validation in the API layer)."""
        with db_transaction.atomic():
            user.set_password(new_password)
            user.save(update_fields=['password', 'password_changed_at'])
        UserService.send_password_changed_email(user)

    @staticmethod
    def change_password(user: User, current_password: str, new_password: str) -> None:
        """Change user password with validation."""
        if not user.check_password(current_password):
            raise UserInvalidPasswordError()

        with db_transaction.atomic():
            user.set_password(new_password)
            user.save(update_fields=['password', 'password_changed_at'])

        UserService.send_password_changed_email(user)

    @staticmethod
    def _send_reset_password_email(user, requested_by_admin: bool = False) -> None:
        """Send the password reset link email (shared side-effect helper).

        Same link the forgot-password flow sends: the existing
        default_token_generator token, consumed by POST /api/auth/reset-password.
        `requested_by_admin` adds the administrator-requested notice so an
        admin-triggered send still notifies the member it targets.
        """
        uidb64 = urlsafe_base64_encode(force_bytes(user.pk))
        token = default_token_generator.make_token(user)
        reset_url = f'{settings.FRONTEND_URL}/reset-password?uid={uidb64}&token={token}'
        user_name = user.full_name or user.email

        EmailService.send_email(
            to=user.email,
            subject='Reset your password - Owlgarth Finances',
            template_name='email/reset_password',
            context={'user_name': user_name, 'reset_url': reset_url, 'requested_by_admin': requested_by_admin},
        )

    @staticmethod
    def send_reset_password_email(email: str) -> None:
        """Send a password reset email if the user exists.

        Returns silently (with a small delay) when no user is found, to normalize
        response timing and avoid leaking whether an email address is registered.
        """
        user = User.objects.filter(email=email).first()
        if not user:
            time.sleep(random.uniform(0.1, 0.3))
            return

        UserService._send_reset_password_email(user)

    @staticmethod
    def send_admin_password_reset_email(user) -> None:
        """Send a workspace member the password reset link.

        The admin-triggered variant of the forgot-password flow: the member
        sets their own password through the emailed link. The reset email
        itself is the notification that an admin requested the reset.
        """
        UserService._send_reset_password_email(user, requested_by_admin=True)

    @staticmethod
    def send_password_changed_email(user, changed_by_admin: bool = False) -> None:
        user_name = user.full_name or user.email
        EmailService.send_email(
            to=user.email,
            subject='Your password was changed - Owlgarth Finances',
            template_name='email/password_changed',
            context={'user_name': user_name, 'changed_by_admin': changed_by_admin},
        )

    @staticmethod
    def verify_email(token: str) -> User:
        user_id = verify_verification_token(token)
        if not user_id:
            raise UserInvalidVerificationTokenError()
        user = User.objects.filter(id=user_id).first()
        if not user:
            raise UserInvalidVerificationTokenError()
        if user.email_verified:
            raise UserAlreadyVerifiedError()
        user.email_verified = True
        user.save(update_fields=['email_verified'])
        return user

    @staticmethod
    def send_registration_emails(user: User) -> None:
        token = generate_verification_token(user.id)
        verification_url = f'{settings.FRONTEND_URL}/verify-email?token={token}'
        user_name = user.full_name or user.email

        EmailService.send_email(
            to=user.email,
            subject='Verify your email — Owlgarth Finances',
            template_name='email/verify_email',
            context={'user_name': user_name, 'verification_url': verification_url},
        )
        EmailService.send_email(
            to=user.email,
            subject='Welcome to Owlgarth Finances!',
            template_name='email/welcome',
            context={'user_name': user_name},
        )

    @staticmethod
    def resend_verification(email: str) -> None:
        user = User.objects.filter(email=email).first()
        if not user or user.email_verified:
            time.sleep(random.uniform(0.1, 0.3))
            return

        token = generate_verification_token(user.id)
        verification_url = f'{settings.FRONTEND_URL}/verify-email?token={token}'

        EmailService.send_email(
            to=user.email,
            subject='Verify your email — Owlgarth Finances',
            template_name='email/verify_email',
            context={
                'user_name': user.full_name or user.email,
                'verification_url': verification_url,
            },
        )

    @staticmethod
    def request_email_change(user: User, password: str, new_email: str) -> None:
        if not user.check_password(password):
            raise UserInvalidPasswordError()

        new_email = new_email.lower()

        if new_email == user.email:
            raise UserSameEmailError()

        if User.objects.filter(email=new_email).exists():
            raise UserEmailAlreadyInUseError()

        with db_transaction.atomic():
            user.pending_email = new_email
            user.save(update_fields=['pending_email'])

        token = generate_email_change_token(user.id, new_email)
        confirm_url = f'{settings.FRONTEND_URL}/confirm-email-change?token={token}'

        UserService._send_email_change_verify_email(user, new_email, confirm_url)

    @staticmethod
    def _send_email_change_verify_email(user, new_email, confirm_url):
        EmailService.send_email(
            to=new_email,
            subject='Confirm your new email - Owlgarth Finances',
            template_name='email/email_change_verify',
            context={
                'user_name': user.full_name or user.email,
                'confirm_url': confirm_url,
                'new_email': new_email,
            },
        )

    @staticmethod
    def confirm_email_change(user: User, token: str) -> None:
        result = verify_email_change_token(token)
        if not result:
            raise UserInvalidEmailChangeTokenError()

        user_id, new_email = result
        if user.id != user_id:
            raise UserInvalidEmailChangeTokenError()

        if user.pending_email != new_email:
            raise UserInvalidEmailChangeTokenError(_('This email change request is no longer valid'))

        if User.objects.filter(email=new_email).exclude(id=user.id).exists():
            raise UserEmailAlreadyInUseError()

        old_email = user.email

        with db_transaction.atomic():
            user.email = new_email
            user.pending_email = ''
            user.email_verified = True
            try:
                user.save(update_fields=['email', 'pending_email', 'email_verified'])
            except IntegrityError:
                raise UserEmailAlreadyInUseError()

        UserService._send_email_change_notify_email(user, old_email, new_email)

    @staticmethod
    def _send_email_change_notify_email(user, old_email, new_email):
        EmailService.send_email(
            to=old_email,
            subject='Your email was changed - Owlgarth Finances',
            template_name='email/email_change_notify',
            context={
                'user_name': user.full_name or new_email,
                'old_email': old_email,
                'new_email': new_email,
            },
        )

    @staticmethod
    def record_consent(user: User, consent_type: str, version: str, ip_address: str | None = None) -> UserConsent:
        """
        Record a consent grant.

        Args:
            user: The user granting consent
            consent_type: One of ConsentType values ('terms_of_service', 'privacy_policy')
            version: Version string of the document (e.g., '1.0')
            ip_address: Client IP address for audit purposes

        Returns:
            The created UserConsent record

        Raises:
            HttpError(400): If consent_type is invalid
        """
        if consent_type not in ConsentType.values:
            raise UserInvalidConsentTypeError(consent_type)
        return UserConsent.objects.create(
            user=user,
            consent_type=consent_type,
            version=version,
            ip_address=ip_address,
        )

    @staticmethod
    def withdraw_consent(user: User, consent_type: str) -> UserConsent:
        """
        Withdraw the most recent active consent of a given type.

        Sets withdrawn_at timestamp on the consent record (does not delete it).

        Raises:
            HttpError(404): If no active consent exists for this type
        """
        consent = (
            UserConsent.objects.filter(user=user, consent_type=consent_type, withdrawn_at__isnull=True)
            .order_by('-granted_at')
            .first()
        )
        if not consent:
            raise UserConsentNotFoundError()
        consent.withdrawn_at = timezone.now()
        consent.save(update_fields=['withdrawn_at'])
        return consent

    @staticmethod
    def get_active_consents(user: User) -> list:
        """Get all active (non-withdrawn) consents for a user."""
        return list(UserConsent.objects.filter(user=user, withdrawn_at__isnull=True).order_by('-granted_at'))

    @staticmethod
    def get_consent_status(user: User) -> dict:
        """
        Check whether the user's active consents match the current document versions.

        Returns a dict suitable for ConsentStatusOut. If either consent is missing
        or on an older version, needs_reconsent will be True.
        """
        terms_version = get_terms()['version']
        privacy_version = get_privacy()['version']

        active = {}
        for c in UserConsent.objects.filter(user=user, withdrawn_at__isnull=True).order_by(
            'consent_type', '-granted_at'
        ):
            active.setdefault(c.consent_type, c.version)
        terms_current = active.get(ConsentType.TERMS_OF_SERVICE) == terms_version
        privacy_current = active.get(ConsentType.PRIVACY_POLICY) == privacy_version
        return {
            'terms_current': terms_current,
            'privacy_current': privacy_current,
            'terms_version_required': terms_version,
            'privacy_version_required': privacy_version,
            'needs_reconsent': not (terms_current and privacy_current),
        }

    @staticmethod
    def check_deletion(user: User) -> dict:
        """
        Check what would be affected by account deletion.

        Returns a dict with:
        - can_delete: bool - False if user owns workspaces with other members
        - blocking_workspaces: list of workspaces preventing deletion (name + member count)
        - solo_workspaces: list of workspace names that would be fully deleted
        - shared_workspace_memberships: count of memberships in non-owned workspaces
        - total_transactions: count of transactions created by this user
        - total_planned_transactions: count of planned transactions created by this user
        """
        owned_workspaces = Workspace.objects.filter(owner=user)
        blocking = []
        solo = []

        for ws in owned_workspaces:
            member_count = WorkspaceMember.objects.filter(workspace=ws).count()
            if member_count > 1:
                blocking.append({'id': ws.id, 'name': ws.name, 'member_count': member_count})
            else:
                solo.append(ws.name)

        shared_memberships = WorkspaceMember.objects.filter(user=user).exclude(workspace__owner=user).count()

        return {
            'can_delete': len(blocking) == 0,
            'blocking_workspaces': blocking if blocking else None,
            'solo_workspaces': solo,
            'shared_workspace_memberships': shared_memberships,
            'total_transactions': Transaction.objects.filter(created_by=user).count(),
            'total_planned_transactions': PlannedTransaction.objects.filter(created_by=user).count(),
        }

    @staticmethod
    def _delete_account_core(user: User) -> dict:
        """
        Shared deletion core: everything delete_account does after its
        password check, minus the notification email.

        Raises UserDeletionBlockedError when the user owns a workspace with
        other members - before any write. Callers that already hold the
        password (the API endpoint via delete_account) and callers that
        cannot password-check (the cleanup_probe_users management command,
        which also skips the email: probe addresses have no inboxes) both
        route through here so the deletion ordering exists in one place.

        Returns:
            dict with 'deleted_workspaces' (list of workspace names deleted)
        """
        owned_workspaces = Workspace.objects.filter(owner=user)

        # Check for blocking workspaces
        blocking_workspaces = []
        for ws in owned_workspaces:
            member_count = WorkspaceMember.objects.filter(workspace=ws).count()
            if member_count > 1:
                blocking_workspaces.append(ws.name)

        if blocking_workspaces:
            raise UserDeletionBlockedError(blocking_workspaces)

        # Delete solo-owned workspaces and all their data
        deleted_workspace_names = list(owned_workspaces.values_list('name', flat=True))

        with db_transaction.atomic():
            for ws in owned_workspaces:
                delete_workspace_financial_records(ws.id)

            # Now delete workspaces (CASCADE deletes enablements, members, etc.)
            owned_workspaces.delete()

            # Remove memberships from non-owned workspaces (if any remain)
            WorkspaceMember.objects.filter(user=user).delete()

            # Delete bookmarks (user FK CASCADE handles this, but explicit for defense-in-depth)
            Bookmark.objects.filter(user=user).delete()

            # Delete favorites (user FK CASCADE handles this, but explicit for
            # defense-in-depth)
            TransactionFavorite.objects.filter(user=user).delete()

            # Delete per-workspace view settings (user FK CASCADE handles
            # this, but explicit for defense-in-depth)
            UserWorkspaceSettings.objects.filter(user=user).delete()

            # Delete reminder settings (CASCADE handles this, but explicit for defense-in-depth;
            # the reminders themselves cascade with the user)
            NotificationSettings.objects.filter(user=user).delete()

            # Delete 2FA records (CASCADE handles this, but explicit for defense-in-depth)
            UserTwoFactor.objects.filter(user=user).delete()

            # Delete preferences (CASCADE handles this, but explicit for defense-in-depth)
            UserPreferences.objects.filter(user=user).delete()

            # Delete user
            # SET_NULL: UserConsent (retained for GDPR audit), created_by/updated_by on financial models
            user.delete()

        return {'deleted_workspaces': deleted_workspace_names}

    @staticmethod
    def delete_account(user: User, password: str) -> dict:
        """
        Permanently delete user account and all associated data (GDPR Article 17).

        Process:
        1. Verify password (security check)
        2. Check for blocking workspaces (owned with other members) → raise 400
        3. Delete solo-owned workspaces (CASCADE handles all child data)
        4. Remove memberships from non-owned workspaces
        5. Delete user record (CASCADE: preferences; SET_NULL: consents, audit refs)

        Args:
            user: The user requesting deletion
            password: User's password for confirmation

        Returns:
            dict with 'deleted_workspaces' (list of workspace names deleted)

        Raises:
            UserInvalidPasswordError (400): Invalid password
            UserDeletionBlockedError (400): User owns workspaces with other members
        """
        if not user.check_password(password):
            raise UserInvalidPasswordError(_('Invalid password'))

        # Capture user details before deletion
        user_email = user.email
        user_name = user.full_name or user.email

        result = UserService._delete_account_core(user)

        EmailService.send_email(
            to=user_email,
            subject='Your Owlgarth Finances account has been deleted - Owlgarth Finances',
            template_name='email/account_deleted',
            context={'user_name': user_name},
        )

        return result

    @staticmethod
    def reset_account(
        user: User,
        password: str,
        workspace_name: str,
        currency_codes: list[str] | None = None,
        confirm_shared: bool = False,
    ) -> dict:
        """
        Wipe the user's data back to a fresh post-registration state.

        Deletes every workspace the user OWNS (including shared ones - other
        member users keep their accounts, only their access to the deleted
        workspaces goes away), then creates a fresh default workspace with the
        standard starter setup (Main account, General budget, current period,
        starter categories). Memberships in workspaces owned by other users are
        left untouched - that data belongs to its owners.

        Deleting owned workspaces that other members share requires
        confirm_shared - otherwise a single POST would silently destroy data
        other people are using.

        Unlike delete_account, the user row, credentials, preferences, 2FA and
        consents all survive: this exists for testing/starting over without
        re-registering.
        """
        from workspaces.services import WorkspaceService

        if not user.check_password(password):
            raise UserInvalidPasswordError(_('Invalid password'))

        owned_workspaces = Workspace.objects.filter(owner=user)

        if not confirm_shared:
            shared = [ws.name for ws in owned_workspaces if WorkspaceMember.objects.filter(workspace=ws).count() > 1]
            if shared:
                raise ValidationError(
                    _(
                        'These workspaces are shared with other members: %(workspaces)s. '
                        'Set confirm_shared to delete them anyway.'
                    )
                    % {'workspaces': ', '.join(sorted(shared))},
                    code='reset_shared_workspaces',
                )
        deleted_workspace_names = list(owned_workspaces.values_list('name', flat=True))

        with db_transaction.atomic():
            for ws in owned_workspaces:
                delete_workspace_financial_records(ws.id)
            owned_workspaces.delete()

            workspace = WorkspaceService.create_workspace(
                user=user, name=workspace_name, currency_codes=currency_codes, create_demo=False
            )

        return {
            'deleted_workspaces': deleted_workspace_names,
            'workspace_id': workspace.id,
            'workspace_name': workspace.name,
        }

    @staticmethod
    def export_all_data(user: User) -> dict:
        """
        Export all personal data for GDPR compliance (Articles 15, 20).

        Returns a comprehensive dict containing:
        - User profile (email, name, timestamps)
        - Preferences (calendar settings)
        - Consent records (all, including withdrawn)
        - For each workspace the user belongs to:
          - Workspace name, user's role, join date
          - All budget accounts with their periods
          - All transactions, planned transactions, recurring rules, currency exchanges, budgets, balances

        The output is designed to be serialized as JSON and downloaded as a file.
        All Decimal values are converted to strings, all datetimes to ISO format.
        """
        # 1. Profile
        profile = {
            'id': user.id,
            'email': user.email,
            'email_verified': user.email_verified,
            'pending_email': user.pending_email or None,
            'full_name': user.full_name,
            'is_active': user.is_active,
            'created_at': user.created_at.isoformat(),
            'updated_at': user.updated_at.isoformat(),
            'last_login': user.last_login.isoformat() if user.last_login else None,
        }

        # 2. Preferences
        preferences = None
        try:
            prefs = user.preferences
            preferences = {
                'calendar_start_day': prefs.calendar_start_day,
                'font_family': prefs.font_family,
                'language': prefs.language,
                'number_format': prefs.number_format,
                'bookmark_visible_limit': prefs.bookmark_visible_limit,
                'theme': prefs.theme,
                'start_page': prefs.start_page,
                'density': prefs.density,
                'tutorial_seen': prefs.tutorial_seen,
                'created_at': prefs.created_at.isoformat(),
                'updated_at': prefs.updated_at.isoformat(),
            }
        except UserPreferences.DoesNotExist:
            pass

        # 3. Two-Factor Authentication
        two_factor = UserTwoFactor.objects.filter(user=user).first()
        two_factor_data = {
            'is_enabled': two_factor.is_enabled if two_factor else False,
            'last_used_at': str(two_factor.last_used_at) if two_factor and two_factor.last_used_at else None,
            'created_at': str(two_factor.created_at) if two_factor else None,
        }

        # 4. Consents (all, including withdrawn - full audit trail)
        consents = list(
            UserConsent.objects.filter(user=user)
            .order_by('-granted_at')
            .values('consent_type', 'version', 'granted_at', 'withdrawn_at', 'ip_address')
        )

        # 5. Reminder settings; the reminders themselves are derived and not exported
        notification_row = NotificationSettings.objects.filter(user=user).first()
        notification_settings = None
        if notification_row:
            muted = notification_row.muted_workspaces.filter(members__user=user)
            notification_settings = {
                'timezone': notification_row.timezone,
                'remind_at': notification_row.remind_at.isoformat(),
                'rules': normalize_rules(notification_row.rules),
                'muted_workspace_names': list(muted.values_list('name', flat=True)),
            }

        # 6. Workspace data (full account/budgeting hierarchy)
        memberships = WorkspaceMember.objects.filter(user=user).select_related('workspace')
        workspace_data = [UserService._export_workspace(m) for m in memberships]

        return {
            'export_version': EXPORT_VERSION,
            'app_version': settings.APP_VERSION,
            'exported_at': timezone.now().isoformat(),
            'profile': profile,
            'preferences': preferences,
            'two_factor': two_factor_data,
            'consents': consents,
            'notification_settings': notification_settings,
            'workspaces': workspace_data,
        }

    @staticmethod
    def _export_workspace(membership) -> dict:
        """Serialize one workspace's full hierarchy for the GDPR export.

        Rate-limited (3/hour), so the nested per-budget queries are acceptable.
        Records reference budgets/categories/accounts by name - names are
        unique within their scope, so the importer can rebuild every FK.
        Transactions and recurring rules have no unique name, so each row
        carries a `ref` (its own id, meaningful only inside this file) that a
        planned payment points at.
        """
        from budgeting.models import Budget
        from categories.models import Category
        from currencies.models import WorkspaceCurrency
        from transactions.models import Tag

        ws = membership.workspace

        budgets = []
        for budget in Budget.objects.for_workspace(ws.id).prefetch_related('currencies__currency'):
            categories = [
                {
                    'name': c.name,
                    'is_archived': c.is_archived,
                    'color': c.color,
                    'icon': c.icon,
                    'display_order': c.display_order,
                }
                for c in Category.objects.filter(budget=budget)
            ]
            periods = []
            for period in budget.periods.select_related('plan_copied_from').all():
                periods.append(
                    {
                        'name': period.name,
                        'start_date': period.start_date.isoformat(),
                        'end_date': period.end_date.isoformat(),
                        'is_custom': period.is_custom,
                        # The plan's copy provenance as the source period's
                        # start_date, resolved against the same budget's
                        # periods on import.
                        'plan_copied_from_start': (
                            period.plan_copied_from.start_date.isoformat() if period.plan_copied_from_id else None
                        ),
                        'plan_edited_at': period.plan_edited_at.isoformat() if period.plan_edited_at else None,
                        'category_budgets': [
                            {
                                'category_name': cb.category.name,
                                'currency_code': cb.currency.code,
                                'amount': cb.amount,
                            }
                            for cb in period.category_budgets.select_related('category', 'currency')
                        ],
                    }
                )
            budgets.append(
                {
                    'name': budget.name,
                    'description': budget.description,
                    'color': budget.color,
                    'icon': budget.icon,
                    'is_active': budget.is_active,
                    'display_order': budget.display_order,
                    'currency_codes': budget.currency_codes,
                    'cadence': budget.cadence,
                    'cadence_weeks': budget.cadence_weeks,
                    'cadence_anchor': budget.cadence_anchor.isoformat() if budget.cadence_anchor else None,
                    'month_start_day': budget.month_start_day,
                    'categories': categories,
                    'periods': periods,
                }
            )

        # Personal bookmarks, name-referenced like every other section. params is the
        # one place raw ids appear in a bookmark (the transactions/planned/
        # transfers pages write CSVs of account/budget/category ids into the
        # URL query string), so the id-bearing keys translate to names here
        # and back to ids on import: 'account' -> account names CSV,
        # 'budget' -> budget names CSV, 'category' -> '<Budget>::<Category>'
        # qualified CSV (the importer's category_map is keyed by exactly
        # that pair). Account bookmarks export the account FK by
        # account_name, mirroring budget_name. Personal rows only: the
        # section carries the exporting member's own bookmarks, never other
        # members'.
        account_name_by_id = dict(Account.objects.for_workspace(ws.id).values_list('id', 'name'))
        budget_name_by_id = dict(Budget.objects.for_workspace(ws.id).values_list('id', 'name'))
        category_qualified_by_id = {
            cat_id: f'{budget_name_by_id.get(budget_id)}::{cat_name}'
            for cat_id, budget_id, cat_name in Category.objects.for_workspace(ws.id).values_list(
                'id', 'budget_id', 'name'
            )
        }
        bookmarks = [
            {
                'name': b.name,
                'icon': b.icon,
                'color': b.color,
                'kind': b.kind,
                'budget_name': b.budget.name if b.budget else None,
                'account_name': b.account.name if b.account else None,
                'currency_code': b.currency_code,
                'params_names': UserService._export_bookmark_params(
                    b.params, account_name_by_id, budget_name_by_id, category_qualified_by_id
                ),
                'position': b.position,
                'is_pinned': b.is_pinned,
            }
            for b in Bookmark.objects.for_workspace(ws.id)
            .filter(user=membership.user)
            .select_related('account', 'budget')
            .order_by('position', 'id')
        ]

        # Personal favorites, name-referenced like every other section. Personal rows
        # only: the section carries the exporting member's own favorites,
        # never other members'. budget_name is the category's budget (the
        # importer's category_map is keyed by exactly that pair).
        favorites = [
            {
                'name': fav.name,
                'type': fav.type,
                'description': fav.description,
                'amount': fav.amount,
                'account_name': fav.account.name if fav.account else None,
                'budget_name': fav.category.budget.name if fav.category else None,
                'category_name': fav.category.name if fav.category else None,
                'note': fav.note,
                'position': fav.position,
            }
            for fav in TransactionFavorite.objects.for_workspace(ws.id)
            .filter(user=membership.user)
            .select_related('account', 'category__budget')
            .order_by('position', 'id')
        ]

        # Workspace-shared tags, name-referenced like every other section (the
        # transaction rows below carry tag_names; the importer rebuilds the
        # M2M links from this section keyed by lower-cased name). Shared
        # rows: every member's tags, never just the exporting member's.
        tags = [{'name': tag.name, 'color': tag.color} for tag in Tag.objects.for_workspace(ws.id).order_by('name')]

        member_settings_row = UserWorkspaceSettings.objects.for_workspace(ws.id).filter(user=membership.user).first()

        return {
            'workspace_id': ws.id,
            'workspace_name': ws.name,
            # `or None` normalizes a blank string to null for cleaner JSON
            # (the nullable-string export idiom).
            'icon': ws.icon or None,
            'color': ws.color or None,
            'role': membership.role,
            'joined_at': membership.created_at.isoformat(),
            'default_budget_name': budget_name_by_id.get(ws.default_budget_id),
            'enabled_currencies': [
                {
                    'code': wc.currency.code,
                    'name': wc.currency.name,
                    'symbol': wc.currency.symbol,
                    'decimals': wc.currency.decimals,
                    'is_custom': wc.currency.is_custom,
                    'is_hidden': wc.is_hidden,
                }
                for wc in WorkspaceCurrency.objects.filter(workspace=ws).select_related('currency')
            ],
            'accounts': [
                {
                    'name': a.name,
                    'type': a.type,
                    'currency_code': a.currency.code,
                    'opening_balance': a.opening_balance,
                    'is_archived': a.is_archived,
                    'is_default_for_currency': a.is_default_for_currency,
                    'display_order': a.display_order,
                    'color': a.color,
                    'icon': a.icon,
                    'note': a.note,
                    'exclude_from_totals': a.exclude_from_totals,
                }
                for a in Account.objects.for_workspace(ws.id).select_related('currency')
            ],
            'budgets': budgets,
            'transactions': [
                {
                    'ref': t.id,
                    'date': t.date.isoformat(),
                    'description': t.description,
                    'note': t.note,
                    'amount': t.amount,
                    'type': t.type,
                    'budget_name': t.category.budget.name if t.category else None,
                    'category_name': t.category_name,
                    'account_name': t.account_name,
                    'currency_code': t.currency_code,
                    'original_amount': t.original_amount,
                    'original_currency_code': t.original_currency_code,
                    # The account the linked auto-adjustment lives on, None when
                    # the facet is informational-only. all() + index reads the prefetch cache; .first() would
                    # re-order by pk and re-query per row (at most one
                    # generated adjustment per source, so [0] is exact).
                    'original_account_name': (
                        adjustments[0].account.name if (adjustments := t.generated_adjustments.all()) else None
                    ),
                    # Sorted names, resolved against the tags section on
                    # import. all() reads the prefetch cache ('tags' is in
                    # the prefetch list below).
                    'tag_names': sorted(tag.name for tag in t.tags.all()),
                    'items': [
                        {
                            'name': item.name,
                            'quantity': item.quantity,
                            'unit_price': item.unit_price,
                            'line_total': item.line_total,
                            # The category is a name inside the transaction's
                            # budget; the flag preserves the user-editable
                            # remainder row (name + category).
                            'category_name': item.category.name if item.category else None,
                            'is_remainder': item.is_remainder,
                        }
                        for item in t.items.all()
                    ],
                    'attachments': AttachmentService.export_for_transaction(t),
                }
                for t in Transaction.objects.for_workspace(ws.id)
                # Derived rows never serialize: source-linked adjustments are
                # regenerated by import_all_data, so exporting them as
                # standalone rows would break the round-trip.
                .filter(source_transaction__isnull=True)
                .select_related('account', 'currency', 'category__budget', 'original_currency')
                .prefetch_related('items__category', 'attachments', 'generated_adjustments__account', 'tags')
            ],
            # Open receipts, metadata plus base64 file. Saved receipts are
            # left out - their file is the transaction's attachment, which
            # travels above.
            'receipts': ReceiptService.export_open(ws.id),
            'transfers': [
                {
                    'ref': tr.id,
                    'date': tr.date.isoformat(),
                    'description': tr.description,
                    'counterparty': tr.counterparty,
                    'is_cross_workspace': tr.is_cross_workspace,
                    # Equal on the two halves of a transfer between workspaces.
                    'link_ref': min(tr.id, tr.linked_transfer_id) if tr.linked_transfer_id else None,
                    'from_account_name': tr.from_account.name if tr.from_account else None,
                    'from_amount': tr.from_amount,
                    'to_account_name': tr.to_account.name if tr.to_account else None,
                    'to_amount': tr.to_amount,
                }
                for tr in Transfer.objects.for_workspace(ws.id).select_related('from_account', 'to_account')
            ],
            'planned_transactions': [
                {
                    'name': pt.name,
                    'amount': pt.amount,
                    'type': pt.type,
                    'planned_date': pt.planned_date.isoformat() if pt.planned_date else None,
                    'payment_date': pt.payment_date.isoformat() if pt.payment_date else None,
                    'payment_amount': pt.payment_amount,
                    'status': pt.status,
                    # The transaction or transfer that paid it and the rule
                    # that made it, by the `ref` those rows carry in this file.
                    'transaction_ref': pt.transaction_id,
                    'transfer_ref': pt.transfer_id,
                    'recurring_ref': pt.recurring_id,
                    'budget_name': pt.category.budget.name if pt.category else None,
                    'category_name': pt.category_name,
                    'account_name': pt.account_name,
                    'to_account_name': pt.to_account.name if pt.to_account else None,
                    'counterparty': pt.counterparty,
                    'currency_code': pt.currency_code,
                }
                for pt in PlannedTransaction.objects.for_workspace(ws.id).select_related(
                    'account', 'to_account', 'category__budget', 'currency'
                )
            ],
            'recurring_transactions': [
                {
                    'ref': rt.id,
                    'name': rt.name,
                    'amount': rt.amount,
                    'type': rt.type,
                    'account_name': rt.account_name or None,
                    'to_account_name': rt.to_account.name if rt.to_account else None,
                    'counterparty': rt.counterparty,
                    'currency_code': rt.currency_code,
                    'budget_name': rt.category.budget.name if rt.category else None,
                    'category_name': rt.category_name,
                    'interval_kind': rt.interval_kind,
                    'interval_count': rt.interval_count,
                    'start_date': rt.start_date.isoformat(),
                    'upfront_count': rt.upfront_count,
                    'materialize_all': rt.materialize_all,
                    'end_date': rt.end_date.isoformat() if rt.end_date else None,
                    'is_active': rt.is_active,
                    # CRITICAL to round-trip: the last_generated_date
                    # occurrence pointer. The materialization window rule
                    # treats a NULL pointer as "never generated", so a
                    # restored rule without it re-materializes occurrences
                    # the source system already generated.
                    'last_generated_date': rt.last_generated_date.isoformat() if rt.last_generated_date else None,
                }
                for rt in RecurringTransaction.objects.for_workspace(ws.id).select_related(
                    'account', 'to_account', 'category__budget', 'currency'
                )
            ],
            'bookmarks': bookmarks,
            'favorites': favorites,
            'tags': tags,
            # The exporting member's own per-workspace view-settings blob, as-is. Unlike
            # bookmark params there is nothing to translate - the blob's
            # enums are plain wire strings. None when the member never
            # saved settings (the preferences-section absence idiom).
            'member_settings': member_settings_row.settings if member_settings_row else None,
        }

    @staticmethod
    def _import_transfer_side(row: dict, account, account_map: dict) -> dict | None:
        """Where a planned or recurring transfer goes; empty for other types, None when the row is broken."""
        if row.get('type') != 'transfer':
            return {}
        to_name = row.get('to_account_name')
        to_account = account_map.get(to_name) if to_name else None
        counterparty = '' if to_name else str(row.get('counterparty') or '')[:120]
        if account is None or to_account == account or not (to_account or counterparty):
            return None
        return {'to_account': to_account, 'counterparty': counterparty}

    @staticmethod
    def _export_bookmark_params(params, account_name_by_id, budget_name_by_id, category_qualified_by_id) -> dict:
        """Translate a bookmark's params dict from raw id CSVs to portable names.

        Only the three id-bearing keys translate ('account', 'budget',
        'category'); every other key rides verbatim (the pages' other params
        are already strings on the URL). Unresolvable ids - a bookmark that
        outlived the account/budget/category it filtered on - drop out of the
        CSV, and a key whose every id is unresolvable drops entirely: an
        empty CSV would narrow the restored bookmark to nothing, which is
        worse than the key being absent (same rule as the import side).
        Names containing ',' (or '::' for categories) cannot round-trip
        through this CSV encoding - accepted edge, mirroring the pages' own
        comma-joined param format.
        """
        id_name_maps = {
            'account': account_name_by_id,
            'budget': budget_name_by_id,
            'category': category_qualified_by_id,
        }
        translated = {}
        for key, value in (params or {}).items():
            id_name_map = id_name_maps.get(key)
            if id_name_map is None:
                translated[key] = value
                continue
            names = []
            for token in str(value).split(','):
                try:
                    name = id_name_map.get(int(token.strip()))
                except (TypeError, ValueError):
                    name = None
                if name:
                    names.append(name)
            if names:
                translated[key] = ','.join(names)
        return translated

    @staticmethod
    @db_transaction.atomic
    def import_all_data(user, data) -> dict:
        """Restore personal data from an export file of the same format.

        Rebuilds the full account/budgeting hierarchy: enabled currencies,
        accounts, budgets, categories, periods, category budgets, transactions
        (with their category + original facet), transfers, planned
        transactions, and recurring rules. Only files with the current
        EXPORT_VERSION are accepted.
        """
        from accounts.models import Account, AccountType
        from budgeting.models import Budget, BudgetCurrency, CategoryBudget, Period
        from categories.models import Category
        from planned_transactions.models import PlannedTransaction, RecurringIntervalKind, RecurringTransaction
        from transactions.models import Tag, Transaction
        from transactions.services import TransactionService
        from transfers.models import Transfer
        from workspaces.services import UserWorkspaceSettingsService

        export_data = data.data
        conflict_strategy = data.conflict_strategy

        if export_data.get('export_version') != EXPORT_VERSION:
            raise ValidationError(
                _(
                    'This file was made by another version of the app (%(version)s) and cannot be restored here. '
                    'Only files exported by a version with the same file format work.'
                )
                % {'version': export_data.get('app_version') or _('unknown')},
                code='import_incompatible_version',
            )

        counts = {
            'imported_workspaces': 0,
            'imported_accounts': 0,
            'imported_budgets': 0,
            'imported_categories': 0,
            'imported_transactions': 0,
            'imported_transfers': 0,
            'imported_planned_transactions': 0,
            'imported_recurring_transactions': 0,
            'imported_bookmarks': 0,
            'imported_favorites': 0,
            'imported_tags': 0,
            'imported_receipts': 0,
            'files_not_restored': 0,
        }
        skipped: dict[str, list[str]] = {'workspaces': [], 'errors': []}
        renamed: dict[str, str] = {}
        notification_settings = export_data.get('notification_settings')
        muted_names = (
            notification_settings.get('muted_workspace_names') if isinstance(notification_settings, dict) else None
        ) or []
        muted_workspaces: list[Workspace] = []

        cross_halves: dict[int, Transfer] = {}
        for ws_data in export_data.get('workspaces', []):
            original_name = ws_data.get('workspace_name')

            # Conflicts only against workspaces this user can see - a global check
            # would leak other tenants' workspace names via the rename report.
            if Workspace.objects.filter(name=original_name, members__user=user).exists():
                if conflict_strategy == 'skip':
                    skipped['workspaces'].append(original_name)
                    continue
                if conflict_strategy == 'rename':
                    new_name = f'{original_name} (imported {datetime.now().strftime("%Y-%m-%d %H:%M")})'
                    renamed[original_name] = new_name
                    original_name = new_name

            workspace = Workspace.objects.create(
                name=original_name,
                owner=user,
                icon=ws_data.get('icon'),
                color=ws_data.get('color'),
            )
            WorkspaceMember.objects.create(workspace=workspace, user=user, role=Role.OWNER)
            counts['imported_workspaces'] += 1
            if ws_data.get('workspace_name') in muted_names:
                muted_workspaces.append(workspace)

            for cur_data in ws_data.get('enabled_currencies', []):
                code = cur_data.get('code')
                if not code:
                    skipped['errors'].append(_('%(name)s: enabled currency missing code') % {'name': original_name})
                    continue
                UserService._resolve_import_currency(
                    workspace,
                    code,
                    name=cur_data.get('name'),
                    symbol=cur_data.get('symbol'),
                    decimals=cur_data.get('decimals', 2),
                    is_hidden=cur_data.get('is_hidden', False),
                )

            account_map: dict[str, object] = {}
            for acc_data in ws_data.get('accounts', []):
                currency_code = acc_data.get('currency_code')
                if not currency_code:
                    skipped['errors'].append(_('%(name)s: account missing currency_code') % {'name': original_name})
                    continue
                currency = UserService._resolve_import_currency(workspace, currency_code)
                account = Account.objects.create(
                    workspace=workspace,
                    name=acc_data.get('name'),
                    type=acc_data.get('type', AccountType.BANK),
                    currency=currency,
                    opening_balance=acc_data.get('opening_balance', 0),
                    is_archived=acc_data.get('is_archived', False),
                    is_default_for_currency=acc_data.get('is_default_for_currency', False),
                    display_order=acc_data.get('display_order', 0),
                    color=acc_data.get('color'),
                    icon=acc_data.get('icon'),
                    note=acc_data.get('note'),
                    exclude_from_totals=acc_data.get('exclude_from_totals', False),
                    created_by=user,
                    updated_by=user,
                )
                account_map[account.name] = account
                counts['imported_accounts'] += 1

            category_map: dict[tuple[str, str], object] = {}
            budget_map: dict[str, object] = {}
            for budget_data in ws_data.get('budgets', []):
                budget = Budget.objects.create(
                    workspace=workspace,
                    name=budget_data.get('name'),
                    description=budget_data.get('description'),
                    color=budget_data.get('color'),
                    icon=budget_data.get('icon'),
                    is_active=budget_data.get('is_active', True),
                    display_order=budget_data.get('display_order', 0),
                    cadence=budget_data.get('cadence', 'monthly'),
                    cadence_weeks=budget_data.get('cadence_weeks'),
                    cadence_anchor=UserService._parse_import_date(budget_data.get('cadence_anchor')),
                    # The coercion keeps a
                    # hand-edited out-of-range value from firing the check
                    # constraint and rolling back the whole import.
                    month_start_day=UserService._coerce_import_month_start_day(budget_data.get('month_start_day')),
                    created_by=user,
                    updated_by=user,
                )
                # Name-keyed budget map for bookmark budget_name resolution -
                # category_map's key tuple only reaches budgets that HAVE
                # categories, and a bookmark may target a category-less one.
                budget_map[budget.name] = budget
                codes = budget_data.get('currency_codes', [])
                # Dedupe preserving first occurrence; list index becomes position.
                for position, code in enumerate(list(dict.fromkeys(codes))):
                    if not code:
                        skipped['errors'].append(_('%(name)s: budget currency missing code') % {'name': original_name})
                        continue
                    BudgetCurrency.objects.create(
                        budget=budget,
                        currency=UserService._resolve_import_currency(workspace, code),
                        position=position,
                    )
                counts['imported_budgets'] += 1

                for cat_data in budget_data.get('categories', []):
                    category = Category.objects.create(
                        workspace=workspace,
                        budget=budget,
                        name=cat_data.get('name'),
                        is_archived=cat_data.get('is_archived', False),
                        color=cat_data.get('color'),
                        icon=cat_data.get('icon'),
                        display_order=cat_data.get('display_order', 0),
                        created_by=user,
                        updated_by=user,
                    )
                    category_map[(budget.name, category.name)] = category
                    counts['imported_categories'] += 1

                imported_periods: list[tuple[Period, dict]] = []
                for period_data in budget_data.get('periods', []):
                    period = Period.objects.create(
                        workspace=workspace,
                        budget=budget,
                        name=period_data.get('name'),
                        start_date=UserService._parse_import_date(period_data.get('start_date')),
                        end_date=UserService._parse_import_date(period_data.get('end_date')),
                        is_custom=period_data.get('is_custom', False),
                        plan_edited_at=UserService._parse_import_datetime(period_data.get('plan_edited_at')),
                        created_by=user,
                        updated_by=user,
                    )
                    imported_periods.append((period, period_data))
                    for cb_data in period_data.get('category_budgets', []):
                        category = category_map.get((budget.name, cb_data.get('category_name')))
                        if not category:
                            continue
                        currency_code = cb_data.get('currency_code')
                        if not currency_code:
                            skipped['errors'].append(
                                _('%(name)s: category budget missing currency_code') % {'name': original_name}
                            )
                            continue
                        CategoryBudget.objects.create(
                            workspace=workspace,
                            period=period,
                            category=category,
                            currency=UserService._resolve_import_currency(workspace, currency_code),
                            amount=cb_data.get('amount'),
                            created_by=user,
                            updated_by=user,
                        )

                # plan_copied_from_start names the copy source by start_date.
                # ONE second pass per budget resolves it after ALL periods of
                # the budget exist - the export writes periods newest-first,
                # so the source row is created after the row referencing it.
                # An unresolvable date imports null (a dangling link is no
                # worse than no link), no skip entry. A garbled date raises like
                # every other date in the file.
                period_by_start = {period.start_date: period for period, _ in imported_periods}
                for period, period_data in imported_periods:
                    source_start = UserService._parse_import_date(period_data.get('plan_copied_from_start'))
                    if source_start and source_start in period_by_start:
                        period.plan_copied_from = period_by_start[source_start]
                        period.save(update_fields=['plan_copied_from'])

            default_budget = budget_map.get(ws_data.get('default_budget_name'))
            if default_budget:
                workspace.default_budget = default_budget
                workspace.save(update_fields=['default_budget'])

            # Workspace-shared tags, created BEFORE the
            # transactions loop so its rows can link through tag_map. Rows restore via objects.create - never the tag
            # service's flows - mirroring the bookmarks/favorites sections.
            tag_map: dict[str, object] = {}
            tag_names_seen: set[str] = set()
            for tag_data in ws_data.get('tags', []):
                # Malformed guard BEFORE anything that writes: a missing name
                # would import a useless row (the name column is NOT NULL).
                name = tag_data.get('name')
                if not name:
                    skipped['errors'].append(_('%(name)s: tag missing name') % {'name': original_name})
                    continue
                # CI duplicate guard (uniq_tag_name_per_workspace_ci would
                # IntegrityError inside this atomic block). Seen-set holds
                # only CREATED names, so a name whose first row failed an
                # earlier guard stays reusable.
                if name.lower() in tag_names_seen:
                    skipped['errors'].append(_('%(name)s: tag duplicate name') % {'name': original_name})
                    continue
                tag = Tag.objects.create(
                    workspace=workspace,
                    name=name,
                    color=tag_data.get('color'),
                    created_by=user,
                    updated_by=user,
                )
                tag_map[name.lower()] = tag
                tag_names_seen.add(name.lower())
                counts['imported_tags'] += 1

            transaction_by_ref: dict[int, Transaction] = {}
            for tx_data in ws_data.get('transactions', []):
                # Grammar guard BEFORE the resolvers that write (the planned
                # and recurring loops guard their own grammar the same way):
                # Transaction.type has no DB constraint - the choices live
                # only on the field - so a bogus hand-edited value would
                # import silently, and a missing or unhashable-shaped value
                # would fail the INSERT inside this atomic block (500 + full
                # rollback for one row). Only hand-edited files reach this
                # (well-formed exports always carry a stored type).
                # Membership reads the hoisted TUPLE above: tuple membership
                # compares with == and never hashes the raw value, so a
                # hand-edited list/dict type skips cleanly instead of
                # TypeError - and the no-default read also catches a missing
                # key (None is no valid choice).
                if tx_data.get('type') not in _IMPORT_TRANSACTION_TYPE_VALUES:
                    skipped['errors'].append(_('%(name)s: transaction has invalid type') % {'name': original_name})
                    continue
                account_name = tx_data.get('account_name')
                # Null/missing account_name = account-less row carrying its own
                # currency; a non-null name that resolves to nothing stays a
                # skip+error (the row references an account the export lacks).
                account = account_map.get(account_name) if account_name else None
                if account_name and not account:
                    skipped['errors'].append(
                        _('%(name)s: transaction references unknown account') % {'name': original_name}
                    )
                    continue
                currency_code = tx_data.get('currency_code')
                if not account and not currency_code:
                    skipped['errors'].append(
                        _('%(name)s: account-less transaction missing currency_code') % {'name': original_name}
                    )
                    continue
                currency = (
                    account.currency if account else UserService._resolve_import_currency(workspace, currency_code)
                )
                category = category_map.get((tx_data.get('budget_name'), tx_data.get('category_name')))
                original_code = tx_data.get('original_currency_code')
                trans = Transaction.objects.create(
                    workspace=workspace,
                    account=account,
                    currency=currency,
                    date=UserService._parse_import_date(tx_data.get('date')),
                    description=tx_data.get('description'),
                    note=tx_data.get('note'),
                    amount=tx_data.get('amount'),
                    type=tx_data.get('type'),
                    category=category,
                    original_amount=tx_data.get('original_amount'),
                    original_currency=(
                        UserService._resolve_import_currency(workspace, original_code) if original_code else None
                    ),
                    created_by=user,
                    updated_by=user,
                )
                # The transaction's tags as sorted names,
                # resolved through tag_map (created above). An unknown name
                # is DROPPED with no error - the row is whole without it
                # (a tag is a label, not a reference the row needs; only a
                # hand-edited file can name a tag the export lacks).
                # Duplicates collapse in .set().
                tag_names = [
                    tag_map[name.lower()]
                    for name in (tx_data.get('tag_names') or [])
                    if name and name.lower() in tag_map
                ]
                if tag_names:
                    trans.tags.set(tag_names)
                # Item categories resolve by name within the transaction's
                # resolved budget only (the same budget as the tx category; a
                # NULL tx category leaves every item NULL-inherit). Resolution
                # goes through the same category_map the tx row used; the map
                # key's budget segment comes from the resolved category's own
                # budget instance (cached on the created row - no extra query).
                # A non-null name that fails to resolve (hand-edited file,
                # cross-budget name) self-heals to NULL-inherit with a skip
                # error - the row still imports, mirroring the unknown-account
                # branch above. Remainder rows resolve identically (they are
                # recategorizable within the same rule).
                item_budget_name = category.budget.name if category else None
                imported_items = []
                for position, item_data in enumerate(tx_data.get('items') or []):
                    item_category = None
                    item_category_name = item_data.get('category_name')
                    if item_category_name and item_budget_name:
                        item_category = category_map.get((item_budget_name, item_category_name))
                        if not item_category:
                            skipped['errors'].append(
                                _('%(name)s: transaction item references unknown category') % {'name': original_name}
                            )
                    imported_items.append(
                        TransactionItem(
                            transaction=trans,
                            position=position,
                            name=item_data.get('name'),
                            quantity=item_data.get('quantity') or 1,
                            unit_price=item_data.get('unit_price'),
                            line_total=item_data.get('line_total'),
                            category=item_category,
                            is_remainder=item_data.get('is_remainder', False),
                        )
                    )
                TransactionItem.objects.bulk_create(imported_items)
                # Coverage invariant (the write path's single writer helper):
                # resizes, adds or drops the remainder around the imported
                # items (the system owns its size), and no-ops
                # adjustments (they never carry items). JSON-round-tripped
                # exports carry the amount as a string, and the in-memory
                # instance keeps the raw value (Django coerces only on the DB
                # round-trip) while the helper does Decimal arithmetic - so
                # reload the row first; a freshly created instance holds no
                # unsaved state.
                trans.refresh_from_db()
                TransactionService._normalize_coverage(trans)
                # Malformed hand-edited attachment entries (non-string
                # content_b64, over-long filename) skip with a report line
                # instead of TypeErroring inside this atomic block.
                restored = AttachmentService.import_for_transaction(
                    user,
                    trans,
                    tx_data.get('attachments'),
                    skipped_errors=skipped['errors'],
                    workspace_name=original_name,
                )
                counts['files_not_restored'] += len(tx_data.get('attachments') or []) - restored
                # A resolvable, currency-matching facet account regenerates the
                # linked auto-adjustment through the same helper the create
                # path uses (single writer): sign, link, and description match
                # a native create, in the importing user's locale.
                facet_account_name = tx_data.get('original_account_name')
                if facet_account_name and trans.original_amount is not None and trans.original_currency_id:
                    facet_account = account_map.get(facet_account_name)
                    if facet_account and facet_account.currency_id == trans.original_currency_id:
                        TransactionService._create_auto_adjustment(user, trans, facet_account)
                    elif facet_account:
                        # Resolvable name, wrong currency - only a hand-edited
                        # file can get here. The facet imports informational.
                        skipped['errors'].append(
                            _('%(name)s: transaction facet account currency mismatch') % {'name': original_name}
                        )
                    else:
                        # The file references a facet account the export lacks;
                        # the source row still imports with its facet.
                        skipped['errors'].append(
                            _('%(name)s: transaction facet references unknown account') % {'name': original_name}
                        )
                counts['imported_transactions'] += 1
                if isinstance(tx_data.get('ref'), int):
                    transaction_by_ref[tx_data['ref']] = trans

            # Open receipts (metadata plus base64 file). Rows restore through ReceiptService.import_open
            # (plain objects.create, nothing dispatched); the beat job reads
            # the waiting rows once the parser is reachable. Malformed
            # hand-edited entries (non-string content_b64, over-long
            # filename, non-string merchant) skip or degrade with a report
            # line instead of failing this atomic block.
            restored = ReceiptService.import_open(
                user,
                workspace,
                ws_data.get('receipts'),
                skipped_errors=skipped['errors'],
                workspace_name=original_name,
            )
            counts['imported_receipts'] += restored
            counts['files_not_restored'] += len(ws_data.get('receipts') or []) - restored

            transfer_by_ref: dict[int, Transfer] = {}
            for tr_data in ws_data.get('transfers', []):
                from_name, to_name = tr_data.get('from_account_name'), tr_data.get('to_account_name')
                from_account, to_account = account_map.get(from_name), account_map.get(to_name)
                # A side may lack an account on purpose: a person or another workspace.
                one_sided = not (from_account and to_account)
                is_cross = one_sided and tr_data.get('is_cross_workspace') is True
                counterparty = str(tr_data.get('counterparty') or '')[:120] if one_sided and not is_cross else ''
                unknown = (from_name and not from_account) or (to_name and not to_account)
                incomplete = not from_account and not to_account
                unnamed = one_sided and not is_cross and not counterparty
                if unknown or incomplete or unnamed or from_account == to_account:
                    skipped['errors'].append(
                        _('%(name)s: transfer references unknown account') % {'name': original_name}
                    )
                    continue
                transfer = Transfer.objects.create(
                    workspace=workspace,
                    from_account=from_account,
                    to_account=to_account,
                    from_amount=tr_data.get('from_amount'),
                    to_amount=tr_data.get('to_amount'),
                    counterparty=counterparty,
                    is_cross_workspace=is_cross,
                    date=UserService._parse_import_date(tr_data.get('date')),
                    description=tr_data.get('description', ''),
                    created_by=user,
                    updated_by=user,
                )
                counts['imported_transfers'] += 1
                if isinstance(tr_data.get('ref'), int):
                    transfer_by_ref[tr_data['ref']] = transfer
                link_ref = tr_data.get('link_ref')
                if is_cross and isinstance(link_ref, int):
                    # The first half waits for the second, which comes with another workspace.
                    other_half = cross_halves.pop(link_ref, None)
                    if other_half is None:
                        cross_halves[link_ref] = transfer
                    elif other_half.workspace_id != workspace.id and bool(other_half.from_account_id) != bool(
                        from_account
                    ):
                        Transfer.objects.filter(id=other_half.id).update(linked_transfer=transfer)
                        Transfer.objects.filter(id=transfer.id).update(linked_transfer=other_half)

            planned_by_rule: list[tuple[PlannedTransaction, object]] = []
            for pt_data in ws_data.get('planned_transactions', []):
                # Guard malformed enums BEFORE the resolvers that write: an
                # explicit null would IntegrityError the NOT NULL column
                # (500 + full rollback for one row), and an unknown value
                # imports a row the services could not produce - a bogus type
                # later fails booking and strands the plan. Only hand-edited
                # files can reach these (well-formed exports always carry
                # both).
                if pt_data.get('type', 'expense') not in _IMPORT_PLANNED_TYPE_VALUES:
                    skipped['errors'].append(
                        _('%(name)s: planned transaction has invalid type') % {'name': original_name}
                    )
                    continue
                if pt_data.get('status', 'pending') not in _IMPORT_PLANNED_STATUS_VALUES:
                    skipped['errors'].append(
                        _('%(name)s: planned transaction has invalid status') % {'name': original_name}
                    )
                    continue
                account_name = pt_data.get('account_name')
                account = account_map.get(account_name) if account_name else None
                if account_name and not account:
                    skipped['errors'].append(
                        _('%(name)s: planned transaction references unknown account') % {'name': original_name}
                    )
                    continue
                currency_code = pt_data.get('currency_code')
                if not account and not currency_code:
                    skipped['errors'].append(
                        _('%(name)s: account-less planned transaction missing currency_code') % {'name': original_name}
                    )
                    continue
                currency = (
                    account.currency if account else UserService._resolve_import_currency(workspace, currency_code)
                )
                category = category_map.get((pt_data.get('budget_name'), pt_data.get('category_name')))
                transaction_ref, transfer_ref = pt_data.get('transaction_ref'), pt_data.get('transfer_ref')
                is_transfer = pt_data.get('type') == 'transfer'
                sides = UserService._import_transfer_side(pt_data, account, account_map)
                if sides is None:
                    skipped['errors'].append(
                        _('%(name)s: planned transfer has no valid destination') % {'name': original_name}
                    )
                    continue
                planned = PlannedTransaction.objects.create(
                    workspace=workspace,
                    account=account,
                    currency=currency,
                    name=pt_data.get('name'),
                    amount=pt_data.get('amount'),
                    type=pt_data.get('type', 'expense'),
                    category=None if is_transfer else category,
                    **sides,
                    planned_date=UserService._parse_import_date(pt_data.get('planned_date')),
                    payment_date=UserService._parse_import_date(pt_data.get('payment_date')),
                    payment_amount=pt_data.get('payment_amount'),
                    status=pt_data.get('status', 'pending'),
                    transaction=(
                        transaction_by_ref.get(transaction_ref)
                        if isinstance(transaction_ref, int) and not is_transfer
                        else None
                    ),
                    transfer=(
                        transfer_by_ref.get(transfer_ref) if isinstance(transfer_ref, int) and is_transfer else None
                    ),
                    created_by=user,
                    updated_by=user,
                )
                planned_by_rule.append((planned, pt_data.get('recurring_ref')))
                counts['imported_planned_transactions'] += 1

            rule_by_ref: dict[int, RecurringTransaction] = {}
            # Fields read through .get() with the model default - never
            # data['field'], so a hand-edited file missing a key degrades to
            # the default. Tolerant shapes mirror the planned-rows loop above.
            for rt_data in ws_data.get('recurring_transactions', []):
                # Guard malformed grammar BEFORE the resolvers that write: a
                # missing start_date would IntegrityError (500 + full rollback
                # for one row), an unknown interval_kind would import a
                # rule the generator silently steps as monthly, and an
                # unknown type imports a rule whose materialized plans later
                # fail booking. Only hand-edited files can reach these
                # (well-formed exports always carry all three).
                if not rt_data.get('start_date'):
                    skipped['errors'].append(
                        _('%(name)s: recurring transaction missing start_date') % {'name': original_name}
                    )
                    continue
                if rt_data.get('interval_kind', 'monthly') not in RecurringIntervalKind.values:
                    skipped['errors'].append(
                        _('%(name)s: recurring transaction has invalid interval_kind') % {'name': original_name}
                    )
                    continue
                if rt_data.get('type', 'expense') not in _IMPORT_RECURRING_TYPE_VALUES:
                    skipped['errors'].append(
                        _('%(name)s: recurring transaction has invalid type') % {'name': original_name}
                    )
                    continue
                # Grammar guard before the walk and the create: the model
                # enforces interval_count >= 1 only at the DB
                # (recurring_interval_count_gte_1) and the import path has no
                # schema validation. A 0/negative value would hang the
                # materialize walk forever (its stepper advances by
                # timedelta(days=interval_count), so 0 never moves), and a
                # string/float breaks the walk's arithmetic - either way one
                # hand-edited row would wedge or roll back the WHOLE import,
                # so it skips with a report line instead; a value above 32767
                # (the PositiveSmallIntegerField ceiling) would fail the
                # INSERT with an out-of-range error and rides the same guard.
                # bool is excluded explicitly (an int subclass - true would
                # otherwise pose as 1).
                interval_count = rt_data.get('interval_count', 1)
                if (
                    isinstance(interval_count, bool)
                    or not isinstance(interval_count, int)
                    or not 1 <= interval_count <= 32767
                ):
                    skipped['errors'].append(
                        _('%(name)s: recurring transaction has invalid interval_count') % {'name': original_name}
                    )
                    continue
                # Same grammar guard for upfront_count: the DB enforces the
                # 1-24 range (recurring_upfront_count_range) and the
                # PositiveSmallIntegerField storage only at the INSERT inside
                # this atomic block, so a hand-edited value outside the range
                # (or a non-int, which breaks the INSERT typing) skips the
                # rule with a report line; bool excluded as above.
                upfront_count = rt_data.get('upfront_count', 1)
                if (
                    isinstance(upfront_count, bool)
                    or not isinstance(upfront_count, int)
                    or not 1 <= upfront_count <= 24
                ):
                    skipped['errors'].append(
                        _('%(name)s: recurring transaction has invalid upfront_count') % {'name': original_name}
                    )
                    continue
                # The date parses are pure, so they live with the grammar
                # guards: the range check below runs BEFORE the account and
                # currency resolvers (which write), because an end_date
                # earlier than start_date would fire the recurring_end_gte_start
                # check at the INSERT inside this atomic block and roll back
                # the whole file. A missing end_date stays legal (a rolling
                # rule).
                start_date = UserService._parse_import_date(rt_data.get('start_date'))
                end_date = UserService._parse_import_date(rt_data.get('end_date'))
                if end_date is not None and end_date < start_date:
                    skipped['errors'].append(
                        _('%(name)s: recurring transaction has end_date before start_date') % {'name': original_name}
                    )
                    continue
                last_generated_date = UserService._parse_import_date(rt_data.get('last_generated_date'))
                account_name = rt_data.get('account_name')
                # Two-branch contract, same as planned rows: null/missing
                # account_name = account-less rule with its own currency; a
                # non-null unresolvable name = skip+error (the file references
                # an account the export lacks).
                account = account_map.get(account_name) if account_name else None
                if account_name and not account:
                    skipped['errors'].append(
                        _('%(name)s: recurring transaction references unknown account') % {'name': original_name}
                    )
                    continue
                currency_code = rt_data.get('currency_code')
                if not account and not currency_code:
                    skipped['errors'].append(
                        _('%(name)s: account-less recurring transaction missing currency_code')
                        % {'name': original_name}
                    )
                    continue
                currency = (
                    account.currency if account else UserService._resolve_import_currency(workspace, currency_code)
                )
                # Unresolvable category imports category-less (the create-path
                # degradation), mirroring the planned rows - no skip here.
                category = category_map.get((rt_data.get('budget_name'), rt_data.get('category_name')))
                sides = UserService._import_transfer_side(rt_data, account, account_map)
                if sides is None:
                    skipped['errors'].append(
                        _('%(name)s: recurring transfer has no valid destination') % {'name': original_name}
                    )
                    continue
                # Degradation, not skip (the category-resolution precedent
                # above): a hand-edited materialize_all=true with a
                # missing end_date would violate the
                # recurring_materialize_all_requires_end check inside this
                # atomic block and roll back the WHOLE import, so the flag
                # coerces to False and the rule still restores.
                materialize_all = rt_data.get('materialize_all', False) and end_date is not None
                if materialize_all:
                    # Same cap the create/update path enforces, re-entered
                    # through the owning service's pure helper (never
                    # re-implemented math). The import runs now, so now is
                    # the generation seed a restored rule would use. Past
                    # the cap the flag degrades again - the rule imports as
                    # a rolling rule (report line, not a raise), so the
                    # nightly run materializes only its window instead of
                    # every occurrence out to end_date in one transaction.
                    try:
                        RecurringTransactionService._validate_materialize_all(
                            interval_kind=rt_data.get('interval_kind', 'monthly'),
                            interval_count=interval_count,
                            start_date=start_date,
                            end_date=end_date,
                            materialize_all=True,
                            last_generated_date=last_generated_date,
                            created_at_date=timezone.localdate(),
                        )
                    except RecurringTransactionMaterializeAllLimitError:
                        materialize_all = False
                        skipped['errors'].append(
                            _('%(name)s: recurring transaction materialize_all exceeds the occurrence cap')
                            % {'name': original_name}
                        )
                rule = RecurringTransaction.objects.create(
                    workspace=workspace,
                    account=account,
                    **sides,
                    currency=currency,
                    category=None if rt_data.get('type') == 'transfer' else category,
                    name=rt_data.get('name'),
                    amount=rt_data.get('amount'),
                    type=rt_data.get('type', 'expense'),
                    interval_kind=rt_data.get('interval_kind', 'monthly'),
                    interval_count=interval_count,
                    start_date=start_date,
                    upfront_count=upfront_count,
                    materialize_all=materialize_all,
                    end_date=end_date,
                    is_active=rt_data.get('is_active', True),
                    # Pointer preserved verbatim - the materialization engine
                    # skips occurrences D <= last_generated_date, so a restored
                    # rule never re-materializes what the source system
                    # already generated.
                    last_generated_date=last_generated_date,
                    created_by=user,
                    updated_by=user,
                )
                counts['imported_recurring_transactions'] += 1
                if isinstance(rt_data.get('ref'), int):
                    rule_by_ref[rt_data['ref']] = rule

            # Planned rows import before the rules, so their rule link lands in
            # a second pass. A rule holds each date once
            # (uniq_planned_per_recurring_date): a repeated date in a
            # hand-edited file stays a plain planned payment.
            linked_dates: set[tuple[int, object]] = set()
            for planned, recurring_ref in planned_by_rule:
                rule = rule_by_ref.get(recurring_ref) if isinstance(recurring_ref, int) else None
                if rule is None or (rule.id, planned.planned_date) in linked_dates:
                    continue
                linked_dates.add((rule.id, planned.planned_date))
                planned.recurring = rule
                planned.save(update_fields=['recurring'])

            # Personal bookmarks. DELIBERATE
            # DIVERGENCE from the account skip-the-row pattern: an unresolvable id inside params_names DROPS that one
            # id (with an error entry) instead of skipping the row - a
            # bookmark is a convenience view, not financial data, and a
            # partly-resolved filter is strictly more useful than no
            # bookmark. A budget-kind bookmark whose budget_name does not
            # resolve skips whole (its target IS the bookmark), and an
            # account-kind bookmark whose account_name does not resolve skips
            # whole for the same reason. Rows restore via objects.create -
            # never the bookmark service's create flow (skill rule:
            # side-effecting service flows stay out of the import path) -
            # with positions pinned to file order: the enumerate index
            # renumbers 0..n-1, and since the export orders by (position,
            # id), relative order round-trips exactly without calling the
            # service's next-position helper.
            bookmark_names: set[str] = set()
            for position, bm_data in enumerate(ws_data.get('bookmarks', [])):
                # Malformed guard BEFORE any resolver that writes: a missing
                # name or kind would either IntegrityError (rolling back the
                # whole import for one row) or import a useless row.
                name = bm_data.get('name')
                kind = bm_data.get('kind')
                if not name or not kind:
                    skipped['errors'].append(_('%(name)s: bookmark missing name or kind') % {'name': original_name})
                    continue
                # Unknown kind would import a row the API and UI cannot
                # address (hand-edited files only - well-formed exports
                # always carry a valid kind).
                if kind not in BookmarkKind.values:
                    skipped['errors'].append(_('%(name)s: bookmark has invalid kind') % {'name': original_name})
                    continue
                budget = None
                account = None
                currency_code = None
                if kind == BookmarkKind.BUDGET:
                    budget = budget_map.get(bm_data.get('budget_name'))
                    if budget is None:
                        skipped['errors'].append(
                            _('%(name)s: bookmark references unknown budget') % {'name': original_name}
                        )
                        continue
                    currency_code = bm_data.get('currency_code')
                    if not currency_code:
                        # The bookmark_budget_kind_requires_target check would
                        # IntegrityError inside this atomic block otherwise.
                        skipped['errors'].append(
                            _('%(name)s: budget bookmark missing currency_code') % {'name': original_name}
                        )
                        continue
                elif kind == BookmarkKind.ACCOUNT:
                    # Same graceful-skip rule as budget_name: the account
                    # IS the bookmark, so an unresolvable name skips the row
                    # whole. The unknown-account msgid is shared with the
                    # params id-resolution error below.
                    account = account_map.get(bm_data.get('account_name'))
                    if account is None:
                        skipped['errors'].append(
                            _('%(name)s: bookmark references unknown account') % {'name': original_name}
                        )
                        continue
                # List kinds: budget/account/currency forced to None even
                # when a hand-edited file carries them - the coherence
                # constraints would IntegrityError; silent coercion,
                # materialize_all precedent (a single unrepresentable bit
                # does not lose the row).
                raw_params = bm_data.get('params_names', {})
                if raw_params is None:
                    raw_params = {}
                if not isinstance(raw_params, dict):
                    skipped['errors'].append(_('%(name)s: bookmark has invalid params') % {'name': original_name})
                    continue
                params = {}
                for key, value in raw_params.items():
                    if key == 'category':
                        # Qualified '<Budget>::<Category>' tokens split on the
                        # FIRST '::' into the (budget_name, category_name)
                        # key the category_map is built around.
                        resolved = []
                        for token in str(value).split(','):
                            qualified = token.strip().partition('::')
                            resolved.append(category_map.get((qualified[0], qualified[2])))
                    else:
                        entity_map = {'account': account_map, 'budget': budget_map}.get(key)
                        if entity_map is None:
                            params[key] = value
                            continue
                        resolved = [entity_map.get(token.strip()) for token in str(value).split(',')]
                    ids = [entity.id for entity in resolved if entity is not None]
                    if len(ids) != len(resolved):
                        # One error entry per affected key: unresolvable ids
                        # dropped, resolvable ones kept (partial utility
                        # beats skip-the-row - see the section comment).
                        message = {
                            'account': _('bookmark references unknown account'),
                            'budget': _('bookmark references unknown budget'),
                            'category': _('bookmark references unknown category'),
                        }[key]
                        skipped['errors'].append(_('%(name)s: ') % {'name': original_name} + message)
                    if ids:
                        # All-ids-dropped key drops entirely: an empty CSV
                        # filter would narrow the bookmark to nothing.
                        params[key] = ','.join(str(entity_id) for entity_id in ids)
                # CI duplicate guard (the uniq_bookmark_name_per_user_workspace_ci
                # constraint would IntegrityError inside this atomic block).
                # Seen-set holds only CREATED names, so a name whose first
                # row failed an earlier guard stays reusable.
                if name.lower() in bookmark_names:
                    skipped['errors'].append(_('%(name)s: bookmark duplicate name') % {'name': original_name})
                    continue
                Bookmark.objects.create(
                    workspace=workspace,
                    user=user,
                    kind=kind,
                    name=name,
                    icon=bm_data.get('icon'),
                    color=bm_data.get('color'),
                    position=position,
                    is_pinned=bool(bm_data.get('is_pinned', True)),
                    budget=budget,
                    account=account,
                    currency_code=currency_code,
                    params=params,
                    created_by=user,
                    updated_by=user,
                )
                bookmark_names.add(name.lower())
                counts['imported_bookmarks'] += 1

            # Personal favorites. A favorite is
            # a convenience template, so an unresolvable account or category
            # name imports as NULL with NO error (degradation - the row
            # stays), unlike financial rows which skip. Rows restore via
            # objects.create - never the favorites service's create flow -
            # with positions pinned to file order (enumerate index),
            # mirroring the bookmarks section.
            favorite_names: set[str] = set()
            for position, fav_data in enumerate(ws_data.get('favorites', [])):
                # Malformed guard BEFORE any resolver that writes: a missing
                # name, type or description would import a useless row (the
                # description column is NOT NULL).
                name = fav_data.get('name')
                fav_type = fav_data.get('type')
                description = fav_data.get('description')
                if not name or not fav_type or not description:
                    skipped['errors'].append(
                        _('%(name)s: favorite missing name, type or description') % {'name': original_name}
                    )
                    continue
                # Unknown type would import a row the API cannot accept
                # (hand-edited files only - well-formed exports always carry
                # a valid type).
                if fav_type not in FavoriteType.values:
                    skipped['errors'].append(_('%(name)s: favorite has invalid type') % {'name': original_name})
                    continue
                # Degradation, not skip (the bookmark_visible_limit
                # precedent): a hand-edited non-numeric amount would
                # DataError inside this atomic block and roll back the whole
                # import; it imports as None instead (the optional-field
                # nearest-valid value). Well-formed exports carry the DB's
                # own Decimal, so only hand edits reach the except branch.
                amount = None
                if fav_data.get('amount') is not None:
                    try:
                        amount = Decimal(str(fav_data.get('amount')))
                    except (InvalidOperation, ValueError, TypeError):
                        amount = None
                # References degrade to NULL with no error: the account_map
                # and category_map (keyed by the exported category's budget
                # pair) are the same maps every sibling section resolves
                # through. An absent name and an unresolvable name behave
                # identically.
                account_name = fav_data.get('account_name')
                account = account_map.get(account_name) if account_name else None
                category_name = fav_data.get('category_name')
                category = category_map.get((fav_data.get('budget_name'), category_name)) if category_name else None
                # CI duplicate guard (the uniq_favorite_name_per_user_workspace_ci
                # constraint would IntegrityError inside this atomic block).
                # Seen-set holds only CREATED names, so a name whose first
                # row failed an earlier guard stays reusable.
                if name.lower() in favorite_names:
                    skipped['errors'].append(_('%(name)s: favorite duplicate name') % {'name': original_name})
                    continue
                TransactionFavorite.objects.create(
                    workspace=workspace,
                    user=user,
                    name=name,
                    type=fav_type,
                    description=description,
                    amount=amount,
                    account=account,
                    category=category,
                    note=fav_data.get('note'),
                    position=position,
                    created_by=user,
                    updated_by=user,
                )
                favorite_names.add(name.lower())
                counts['imported_favorites'] += 1

            # The member's own per-workspace view-settings blob. Values flow through the settings service's
            # garbage-tolerant normalizer (a side-effect-free pure helper -
            # the sanctioned re-entry point; import never calls the service's
            # get_or_create/update), and the row restores via objects.create
            # (import convention). A blob that normalizes to all-null (empty
            # or wholly unknown hand-edited content) creates nothing: a
            # zero-information row is noise, and the member's next GET
            # materializes fresh defaults anyway. No counts key - the
            # preferences restore does not count either.
            member_settings = ws_data.get('member_settings')
            if isinstance(member_settings, dict):
                normalized = UserWorkspaceSettingsService._normalize_settings(member_settings)
                if any(value is not None for facets in normalized.values() for value in facets.values()):
                    UserWorkspaceSettings.objects.create(
                        workspace=workspace,
                        user=user,
                        settings=normalized,
                        version=UserWorkspaceSettingsService.CURRENT_VERSION,
                        created_by=user,
                        updated_by=user,
                    )

            # Preferences restore is deliberately minimal: the import never
            # overwrites the importing account's language, font, calendar and
            # number format - those describe the account being imported into.
            # Five keys round-trip:
            # bookmark_visible_limit is bookmarks data that happens to live on
            # the preferences row, theme, start_page and density are the
            # account-level display choices, and tutorial_seen keeps the guided
            # tour closed for someone who already saw it. A missing key leaves the existing
            # value untouched.
            prefs_data = export_data.get('preferences') or {}
            if not isinstance(prefs_data, dict):
                prefs_data = {}
            restore_fields = {}

            bookmark_visible_limit = prefs_data.get('bookmark_visible_limit')
            if bookmark_visible_limit is not None:
                # Degradation, not skip (constraint-coercion precedent): the
                # model domain is any non-negative int (the allowlist guards the
                # API PATCH, not the import); anything else would IntegrityError
                # inside the atomic import, so a hand-edited value restores the
                # default.
                if not isinstance(bookmark_visible_limit, int) or isinstance(bookmark_visible_limit, bool):
                    bookmark_visible_limit = 5
                if bookmark_visible_limit < 0:
                    bookmark_visible_limit = 5
                restore_fields['bookmark_visible_limit'] = bookmark_visible_limit

            for field, choices in (
                ('theme', ThemeChoices),
                ('start_page', StartPageChoices),
                ('density', DensityChoices),
            ):
                value = prefs_data.get(field)
                if value is None:
                    continue
                # Degradation, not skip (the bookmark_visible_limit
                # precedent): a bool, a number or an unknown word restores
                # the field's model default instead of failing the atomic
                # import. The declared default is the only source of truth;
                # never re-derive it from the choices order.
                if value in choices.values:
                    restore_fields[field] = value
                else:
                    restore_fields[field] = UserPreferences._meta.get_field(field).default

            if prefs_data.get('tutorial_seen') is True:
                restore_fields['tutorial_seen'] = True

            if restore_fields:
                preferences = UserService.get_or_create_preferences(user)
                for field, value in restore_fields.items():
                    setattr(preferences, field, value)
                preferences.save(update_fields=list(restore_fields))

        if isinstance(notification_settings, dict):
            UserService._restore_notification_settings(user, notification_settings, muted_workspaces)

        if counts['imported_workspaces'] > 0:
            user.current_workspace = Workspace.objects.filter(owner=user).order_by('-id').first()
            user.save(update_fields=['current_workspace'])

        return {**counts, 'skipped': skipped, 'renamed': renamed}

    @staticmethod
    def _restore_notification_settings(user, data: dict, muted_workspaces: list[Workspace]) -> None:
        """Replace the user's reminder settings with the file's; unusable values keep the current ones."""
        row, _created = NotificationSettings.objects.get_or_create(user=user)
        row.rules = normalize_rules(data.get('rules'))
        if data.get('timezone') in available_timezones():
            row.timezone = data['timezone']
        try:
            row.remind_at = time_of_day.fromisoformat(data.get('remind_at'))
        except (TypeError, ValueError):
            pass
        row.save()
        row.muted_workspaces.add(*muted_workspaces)

    @staticmethod
    def _parse_import_date(value):
        """Parse an exported date, or raise a 400 with context - a garbled
        required date would otherwise surface as an opaque 500."""
        if not value:
            return None
        try:
            return datetime.strptime(value, '%Y-%m-%d').date()
        except (ValueError, TypeError):
            raise ValidationError(_('Invalid date in import data: %(value)r (expected YYYY-MM-DD)') % {'value': value})

    @staticmethod
    def _parse_import_datetime(value):
        """Parse an exported timestamp, or raise a 400 with context."""
        if not value:
            return None
        try:
            return datetime.fromisoformat(value)
        except (ValueError, TypeError):
            raise ValidationError(_('Invalid time in import data: %(value)r') % {'value': value})

    @staticmethod
    def _coerce_import_month_start_day(value):
        """Coerce an imported budget month_start_day into the 1-28 model range.

        Well-formed exports always carry a stored (constraint-valid) value, so
        out-of-range data only appears in hand-edited files: degrade to the
        nearest valid value instead of skipping the row or firing the check
        constraint inside the import's atomic block (the materialize_all
        degradation precedent).
        """
        try:
            return max(1, min(28, int(value)))
        except (TypeError, ValueError):
            return 1

    @staticmethod
    def _resolve_import_currency(workspace, code: str, *, name=None, symbol=None, decimals=2, is_hidden=False):
        """Resolve/enable a catalog currency for an imported workspace.

        Global rows are preferred. Unknown codes create a workspace-owned custom
        row. The currency is enabled for the workspace; ``is_hidden`` restores
        the hidden flag on first creation only (defaults are ignored on the
        get path, so later resolver calls never un-hide an imported row).
        """
        from currencies.models import Currency as CatalogCurrency
        from currencies.models import WorkspaceCurrency

        currency = (
            CatalogCurrency.objects.filter(workspace__isnull=True, code=code).first()
            or CatalogCurrency.objects.filter(workspace=workspace, code=code).first()
        )
        if not currency:
            currency = CatalogCurrency.objects.create(
                code=code,
                name=name or code,
                symbol=symbol or code,
                decimals=decimals,
                is_custom=True,
                workspace=workspace,
            )
        WorkspaceCurrency.objects.get_or_create(
            workspace=workspace, currency=currency, defaults={'is_hidden': is_hidden}
        )
        return currency
