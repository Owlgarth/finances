"""Django-Ninja API endpoints for reminders. Personal: they span the user's workspaces."""

from ninja import Router, Status

from common.auth import JWTAuth
from core.schemas.common import DetailOut
from notifications.schemas import (
    NotificationCountOut,
    NotificationListOut,
    NotificationReadIn,
    NotificationSettingsIn,
    NotificationSettingsOut,
)
from notifications.services import NotificationService, NotificationSettingsService

router = Router(tags=['Notifications'])


@router.get('', auth=JWTAuth(), response={200: NotificationListOut, 401: DetailOut})
def list_notifications(request):
    """The user's newest reminders from every workspace they belong to."""
    return NotificationService.list(request.auth)


@router.get('/unread-count', auth=JWTAuth(), response={200: NotificationCountOut, 401: DetailOut})
def get_unread_count(request):
    """The number on the bell."""
    return {'unread_count': NotificationService.unread_count(request.auth)}


@router.post('/read', auth=JWTAuth(), response={204: None, 401: DetailOut})
def mark_read(request, data: NotificationReadIn):
    """Mark the given reminders as read, or all of them when `ids` is left out."""
    NotificationService.mark_read(request.auth, data.ids)
    return Status(204, None)


@router.get('/settings', auth=JWTAuth(), response={200: NotificationSettingsOut, 401: DetailOut})
def get_settings(request):
    """The user's reminder settings plus the limits each kind allows."""
    return NotificationSettingsService.serialize(NotificationSettingsService.get(request.auth))


@router.patch('/settings', auth=JWTAuth(), response={200: NotificationSettingsOut, 401: DetailOut})
def update_settings(request, data: NotificationSettingsIn):
    """Change the settings that are sent; the rest stay as they are."""
    return NotificationSettingsService.serialize(NotificationSettingsService.update(request.auth, data))
