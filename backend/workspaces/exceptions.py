"""Domain exceptions for the workspaces app."""

from django.conf import settings
from django.utils.translation import gettext_lazy

from common.exceptions import NotFoundError, PermissionDeniedError, ValidationError


class WorkspaceNotFoundError(NotFoundError):
    default_message = gettext_lazy('Workspace not found')
    default_code = 'workspace_not_found'


class WorkspaceMemberNotFoundError(NotFoundError):
    default_message = gettext_lazy('Member not found in this workspace')
    default_code = 'workspace_member_not_found'


class WorkspaceMemberAlreadyExistsError(ValidationError):
    default_message = gettext_lazy('User is already a member of this workspace')
    default_code = 'workspace_member_already_exists'


class WorkspaceMemberLimitReachedError(ValidationError):
    def __init__(self):
        super().__init__(
            gettext_lazy('Workspace member limit reached. Maximum %(max)s members allowed per workspace.')
            % {'max': settings.WORKSPACE_MAX_MEMBERS},
            code='member_limit_reached',
        )


class WorkspaceMemberCannotRemoveSelfError(ValidationError):
    default_message = gettext_lazy('Cannot remove yourself. Use the leave endpoint instead.')
    default_code = 'workspace_member_cannot_remove_self'


class WorkspaceMemberCannotChangeOwnRoleError(ValidationError):
    default_message = gettext_lazy('Cannot change your own role')
    default_code = 'workspace_member_cannot_change_own_role'


class WorkspaceOwnerCannotLeaveError(ValidationError):
    default_message = gettext_lazy('Workspace owner cannot leave. Transfer ownership first or delete the workspace.')
    default_code = 'workspace_owner_cannot_leave'


class WorkspaceOwnerRoleChangeError(ValidationError):
    default_message = gettext_lazy("Cannot change the owner's role")
    default_code = 'workspace_owner_role_change'


class WorkspaceOwnerRemoveError(ValidationError):
    default_message = gettext_lazy('Cannot remove the workspace owner')
    default_code = 'workspace_owner_remove'


class WorkspaceMemberCannotResetOwnPasswordError(ValidationError):
    default_message = gettext_lazy('Cannot reset your own password. Use the change password feature instead.')
    default_code = 'workspace_member_cannot_reset_own_password'


class WorkspaceOwnerPasswordResetError(ValidationError):
    default_message = gettext_lazy("Cannot reset the owner's password")
    default_code = 'workspace_owner_password_reset'


class WorkspaceTransferToCurrentOwnerError(ValidationError):
    default_message = gettext_lazy('Cannot transfer ownership to the current workspace owner')
    default_code = 'workspace_transfer_to_current_owner'


class WorkspacePermissionDeniedError(PermissionDeniedError):
    default_message = gettext_lazy('Only the workspace owner can perform this action.')
    default_code = 'workspace_permission_denied'


class WorkspaceMemberAdminInsufficientError(PermissionDeniedError):
    default_code = 'workspace_member_admin_insufficient'

    def __init__(self, action: str = 'modify'):
        super().__init__(gettext_lazy('Admin cannot %(action)s another admin. Owner required.') % {'action': action})


class WorkspaceInvitationNotFoundError(NotFoundError):
    default_message = gettext_lazy('Invitation not found in this workspace')
    default_code = 'workspace_invitation_not_found'


class WorkspaceInvitationNotPendingError(ValidationError):
    default_message = gettext_lazy('This invitation is no longer pending')
    default_code = 'workspace_invitation_not_pending'


class WorkspaceInvitationInvalidError(ValidationError):
    """One generic reply for every dead link: unknown token, expired,
    revoked, or already accepted. The raw token is the only credential,
    so distinguishing the states would leak nothing the holder needs and
    only sharpen the error surface."""

    default_message = gettext_lazy('This invitation link is invalid or has expired')
    default_code = 'workspace_invitation_invalid'


class WorkspaceInvitationAccountExistsError(ValidationError):
    default_message = gettext_lazy(
        'An account with this email already exists. Sign in and open this invitation link again to join.'
    )
    default_code = 'workspace_invitation_account_exists'


class WorkspaceInvitationEmailMismatchError(ValidationError):
    default_code = 'workspace_invitation_email_mismatch'

    def __init__(self, email: str):
        super().__init__(
            gettext_lazy('This invitation was sent to %(email)s. Sign in with that address to accept it.')
            % {'email': email}
        )


class WorkspaceInvitationPasswordRequiredError(ValidationError):
    default_message = gettext_lazy('Password is required to accept this invitation')
    default_code = 'workspace_invitation_password_required'


class WorkspaceInvitationConsentRequiredError(ValidationError):
    """The new-account accept path omits a legal consent version.

    Only an unknown address creates an account, so only that path needs the
    same TOS/privacy acceptance AuthService.register records; every other
    accept path omits the fields entirely. The fields are schema-optional
    for that reason - requiredness is enforced per-path in the service so
    the failure answers the domain 400 (a schema validator would 422).
    """

    default_message = gettext_lazy('You must accept the Terms of Service and Privacy Policy to create an account')
    default_code = 'workspace_invitation_consent_required'


class WorkspaceInvitationTermsVersionInvalidError(ValidationError):
    """A terms version that does not match the active document (register-parity wording)."""

    default_code = 'workspace_invitation_terms_version_invalid'

    def __init__(self, required_version: str):
        super().__init__(
            gettext_lazy('Must accept current Terms of Service version (%(version)s)') % {'version': required_version}
        )


class WorkspaceInvitationPrivacyVersionInvalidError(ValidationError):
    """A privacy version that does not match the active document (register-parity wording)."""

    default_code = 'workspace_invitation_privacy_version_invalid'

    def __init__(self, required_version: str):
        super().__init__(
            gettext_lazy('Must accept current Privacy Policy version (%(version)s)') % {'version': required_version}
        )
