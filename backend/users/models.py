from django.conf import settings
from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.db import models
from django.db.models import IntegerChoices
from django.utils import timezone
from django.utils.translation import gettext as _

from common.fonts import DEFAULT_FONT


class WeekdayChoices(IntegerChoices):
    MONDAY = 1, 'Monday'
    TUESDAY = 2, 'Tuesday'
    WEDNESDAY = 3, 'Wednesday'
    THURSDAY = 4, 'Thursday'
    FRIDAY = 5, 'Friday'
    SATURDAY = 6, 'Saturday'
    SUNDAY = 7, 'Sunday'


class ThemeChoices(models.TextChoices):
    SYSTEM = 'system', 'System'
    LIGHT = 'light', 'Light'
    DARK = 'dark', 'Dark'


class StartPageChoices(models.TextChoices):
    HOME = 'home', 'Home'
    ACTIVITY = 'activity', 'Activity'
    BUDGET = 'budget', 'Budget'


class DensityChoices(models.TextChoices):
    COMFORTABLE = 'comfortable', 'Comfortable'
    COMPACT = 'compact', 'Compact'


class UserManager(BaseUserManager):
    """Custom user manager for email-based authentication."""

    def normalize_email(self, email):
        return email.lower().strip()

    def create_user(self, email, password=None, **extra_fields):
        if not email:
            raise ValueError(_('The Email field must be set'))
        email = self.normalize_email(email)
        user = self.model(email=email, **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_superuser(self, email, password=None, **extra_fields):
        extra_fields.setdefault('is_staff', True)
        extra_fields.setdefault('is_superuser', True)
        extra_fields.setdefault('is_active', True)

        return self.create_user(email, password, **extra_fields)


class User(AbstractBaseUser, PermissionsMixin):
    """User model with email-based authentication."""

    email = models.EmailField(max_length=255, unique=True, db_index=True)
    full_name = models.CharField(max_length=100, blank=True, null=True)
    current_workspace = models.ForeignKey(
        'workspaces.Workspace', on_delete=models.SET_NULL, null=True, blank=True, related_name='current_users'
    )
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    email_verified = models.BooleanField(default=False)
    pending_email = models.EmailField(max_length=255, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    password_changed_at = models.DateTimeField(null=True, blank=True, editable=False)

    objects = UserManager()

    USERNAME_FIELD = 'email'
    REQUIRED_FIELDS = []

    class Meta:
        db_table = 'users'

    def save(self, *args, **kwargs):
        if self.email:
            self.email = self.email.lower().strip()
        if self.pending_email:
            self.pending_email = self.pending_email.lower().strip()
        super().save(*args, **kwargs)

    def set_password(self, raw_password):
        """Hash the password and stamp password_changed_at.

        Single choke point for password changes: create_user, change_password,
        reset_password (self and admin) all funnel through here. Refresh tokens
        issued before this stamp are rejected by AuthService.refresh.
        """
        super().set_password(raw_password)
        self.password_changed_at = timezone.now()

    def __str__(self):
        return self.email


class UserPreferences(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name='preferences')
    calendar_start_day = models.IntegerField(
        choices=WeekdayChoices,
        default=WeekdayChoices.MONDAY,
        help_text='First day of the week for calendars (1=Monday, 7=Sunday)',
    )
    font_family = models.CharField(
        max_length=20,
        default=DEFAULT_FONT,
        help_text='Font family for the user interface',
    )
    language = models.CharField(
        max_length=10,
        default=settings.DEFAULT_LANGUAGE,
        help_text='UI language code from the language registry',
    )
    number_format = models.CharField(
        max_length=10,
        default=settings.DEFAULT_NUMBER_FORMAT,
        help_text='Number and date formatting style from the language registry',
    )
    bookmark_visible_limit = models.PositiveSmallIntegerField(
        default=5,
        help_text='How many bookmarks render in the sidebar and More menu (0 = all)',
    )
    theme = models.CharField(
        max_length=20,
        choices=ThemeChoices,
        default=ThemeChoices.SYSTEM,
        help_text='UI color theme (system follows the device setting)',
    )
    start_page = models.CharField(
        max_length=20,
        choices=StartPageChoices,
        default=StartPageChoices.HOME,
        help_text='Page the app opens on after sign-in',
    )
    density = models.CharField(
        max_length=20,
        choices=DensityChoices,
        default=DensityChoices.COMFORTABLE,
        help_text='UI density for lists and tables',
    )
    tutorial_seen = models.BooleanField(
        default=False,
        help_text='The guided tour was finished or skipped once, so it no longer opens by itself',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'user_preferences'

    def __str__(self):
        return f'Preferences for {self.user.email}'


class ConsentType(models.TextChoices):
    TERMS_OF_SERVICE = 'terms_of_service', 'Terms of Service'
    PRIVACY_POLICY = 'privacy_policy', 'Privacy Policy'


class UserConsent(models.Model):
    """Tracks user consent for legal documents (GDPR Articles 6, 7).

    Each record represents a single consent grant. When a user withdraws
    consent, withdrawn_at is set rather than deleting the record, preserving
    the audit trail. When legal documents are updated (new version), users
    must re-consent - creating a new record with the new version.
    """

    user = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='consents')
    consent_type = models.CharField(max_length=50, choices=ConsentType.choices)
    version = models.CharField(max_length=20)  # e.g., '1.0', '2.0'
    granted_at = models.DateTimeField(auto_now_add=True)
    withdrawn_at = models.DateTimeField(null=True, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)

    class Meta:
        db_table = 'user_consents'
        indexes = [
            models.Index(fields=['user', 'consent_type']),
        ]

    def __str__(self):
        status = 'withdrawn' if self.withdrawn_at else 'active'
        email = self.user.email if self.user else '[deleted]'
        return f'{email} - {self.consent_type} v{self.version} ({status})'


class UserTwoFactor(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name='two_factor')
    is_enabled = models.BooleanField(default=False)
    encrypted_secret = models.BinaryField()
    backup_codes = models.JSONField(default=list)
    last_used_at = models.DateTimeField(null=True, blank=True)
    last_used_timestep = models.BigIntegerField(null=True, blank=True, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True, null=True, blank=True)

    class Meta:
        db_table = 'user_two_factor'
