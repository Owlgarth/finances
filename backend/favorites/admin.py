"""Django admin configuration for favorites app."""

from django.contrib import admin

from favorites.models import TransactionFavorite


@admin.register(TransactionFavorite)
class TransactionFavoriteAdmin(admin.ModelAdmin):
    """Admin interface for TransactionFavorite model."""

    list_display = (
        'name',
        'user',
        'workspace',
        'type',
        'amount',
        'account',
        'category',
        'position',
        'created_at',
    )
    list_filter = ('type',)
    search_fields = ('name', 'description', 'user__email', 'workspace__name')
    readonly_fields = ('created_at', 'updated_at')
