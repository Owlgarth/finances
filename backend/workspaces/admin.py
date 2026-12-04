"""Django admin configuration for workspaces app."""

from django.contrib import admin

from workspaces.models import Workspace, WorkspaceInvitation, WorkspaceMember


@admin.register(Workspace)
class WorkspaceAdmin(admin.ModelAdmin):
    """Admin interface for Workspace model."""

    list_display = ('name', 'owner', 'created_at', 'updated_at')
    list_filter = ('created_at', 'updated_at')
    search_fields = ('name', 'owner__email')
    readonly_fields = ('created_at', 'updated_at')
    date_hierarchy = 'created_at'


@admin.register(WorkspaceMember)
class WorkspaceMemberAdmin(admin.ModelAdmin):
    """Admin interface for WorkspaceMember model."""

    list_display = ('user', 'workspace', 'role', 'created_at', 'updated_at')
    list_filter = ('role', 'created_at', 'updated_at')
    search_fields = ('user__email', 'workspace__name', 'role')
    readonly_fields = ('created_at', 'updated_at')
    date_hierarchy = 'created_at'


@admin.register(WorkspaceInvitation)
class WorkspaceInvitationAdmin(admin.ModelAdmin):
    """Admin interface for WorkspaceInvitation model.

    token_hash is deliberately not displayed or editable: it is a digest,
    meaningless to operators, and only the emailed raw link consumes it.
    """

    list_display = ('email', 'workspace', 'role', 'invited_by', 'created_at', 'expires_at')
    list_filter = ('role', 'created_at')
    search_fields = ('email', 'workspace__name')
    readonly_fields = ('created_at',)
    date_hierarchy = 'created_at'
