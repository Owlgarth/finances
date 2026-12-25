from django.contrib import admin

from notifications.models import Notification, NotificationSettings


@admin.register(Notification)
class NotificationAdmin(admin.ModelAdmin):
    list_display = ('kind', 'user', 'workspace', 'event_date', 'read_at', 'created_at')
    list_filter = ('kind',)
    raw_id_fields = ('user', 'workspace', 'planned_transaction')


@admin.register(NotificationSettings)
class NotificationSettingsAdmin(admin.ModelAdmin):
    list_display = ('user', 'timezone', 'remind_at')
    raw_id_fields = ('user', 'muted_workspaces')
