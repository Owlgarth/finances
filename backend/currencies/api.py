"""Django-Ninja API endpoints for the currencies app."""

from django.conf import settings
from django.http import HttpRequest, JsonResponse
from ninja import Router

from common.auth import WorkspaceJWTAuth
from common.throttle import rate_limit
from core.schemas import DetailOut
from currencies.schemas import CurrencyCatalogOut, PublicCurrencyOut
from currencies.services import CurrencyCatalogService

router = Router(tags=['Currencies'])


@router.get('', response=list[CurrencyCatalogOut], auth=WorkspaceJWTAuth())
def list_catalog(request: HttpRequest):
    """List the global currency catalog plus the current workspace's custom currencies."""
    return CurrencyCatalogService.list_catalog(request.auth.current_workspace_id)


@router.get('/public-catalog', response={200: list[PublicCurrencyOut], 429: DetailOut})
@rate_limit(
    'public_catalog',
    limit=settings.RATE_LIMIT_PUBLIC_CATALOG,
    period=settings.RATE_LIMIT_PUBLIC_CATALOG_PERIOD,
)
def public_catalog(request: HttpRequest):
    """Public currency catalog (D87): the global ISO catalog, no authentication.

    Identical for every caller and cacheable for a day; never includes
    custom currencies. 429 when the per-IP rate limit fires.
    """
    payload = [
        PublicCurrencyOut.model_validate(row).model_dump() for row in CurrencyCatalogService.list_public_catalog()
    ]
    response = JsonResponse(payload, safe=False)
    response['Cache-Control'] = 'public, max-age=86400'
    return response
