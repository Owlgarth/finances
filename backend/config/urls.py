"""
URL configuration for config project.

The `urlpatterns` list routes URLs to views. For more information please see:
    https://docs.djangoproject.com/en/6.0/topics/http/urls/
"""

from django.contrib import admin
from django.urls import path
from django.utils.translation import gettext
from ninja import NinjaAPI
from ninja.errors import Throttled

from accounts.api import router as accounts_router
from bookmarks.api import router as bookmarks_router
from budgeting.api import router as budgeting_router
from common.exceptions import ServiceError
from common.throttle import AuthenticatedWriteThrottle
from core.api import router as auth_router
from core.legal_api import router as legal_router
from currencies.api import router as currencies_router
from favorites.api import router as favorites_router
from notifications.api import router as notifications_router
from planned_transactions.api import recurring_router
from planned_transactions.api import router as planned_transactions_router
from reports.api import router as reports_router
from transactions.api import router as transactions_router
from transactions.receipts_api import router as receipts_router
from transfers.api import router as transfers_router
from users.api import router as users_router
from workspaces.api import router as workspaces_router

# Create main API instance (single entry point for routing). The default
# throttle applies one per-user limit to every authenticated write (unsafe
# method) across all routers - see AuthenticatedWriteThrottle.
api = NinjaAPI(title='Owlgarth Finances API', version='1.0.0', throttle=AuthenticatedWriteThrottle())


@api.exception_handler(ServiceError)
def service_error_handler(request, exc: ServiceError):
    body: dict = {'detail': exc.message}
    if exc.code:
        body['code'] = exc.code
    return api.create_response(request, body, status=exc.http_status)


@api.exception_handler(Throttled)
def throttled_error_handler(request, exc: Throttled):
    """Keep the per-endpoint decorators' 429 shape: one status and message for every rate limit."""
    return api.create_response(request, {'detail': gettext('Too many requests. Please try again later.')}, status=429)


# Register all routers to the API
api.add_router('/auth', auth_router)
api.add_router('/legal', legal_router)
api.add_router('/users', users_router)
api.add_router('/accounts', accounts_router)
api.add_router('/bookmarks', bookmarks_router)
api.add_router('/favorites', favorites_router)
api.add_router('/budgets', budgeting_router)
api.add_router('/currencies', currencies_router)
api.add_router('/notifications', notifications_router)
api.add_router('/planned-transactions', planned_transactions_router)
api.add_router('/recurring-transactions', recurring_router)
api.add_router('/reports', reports_router)
api.add_router('/receipts', receipts_router)
api.add_router('/transactions', transactions_router)
api.add_router('/transfers', transfers_router)
api.add_router('/workspaces', workspaces_router)

urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/', api.urls),
]
