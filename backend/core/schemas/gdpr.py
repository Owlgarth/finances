"""GDPR-related schemas for account deletion and data portability."""

from typing import Literal

from pydantic import BaseModel, Field

from currencies.schemas import CurrencyCode


class AccountDeleteIn(BaseModel):
    """Input for account deletion - requires password confirmation."""

    password: str


class AccountResetIn(BaseModel):
    """Input for account reset - requires password confirmation.

    workspace_name/currency_codes shape the fresh workspace created after the wipe.
    confirm_shared must be true when any owned workspace has other members -
    the reset deletes those workspaces out from under them.
    """

    password: str
    workspace_name: str = Field('My Workspace', max_length=100)
    currency_codes: list[CurrencyCode] | None = Field(None, min_length=1, max_length=20)
    confirm_shared: bool = False


class AccountResetOut(BaseModel):
    """Result of an account reset."""

    message: str
    deleted_workspaces: list[str]
    workspace_id: int
    workspace_name: str


class BlockingWorkspace(BaseModel):
    """A workspace that blocks account deletion (user owns it + other members exist)."""

    id: int
    name: str
    member_count: int


class AccountDeleteCheckOut(BaseModel):
    """Pre-deletion check showing what will be affected."""

    can_delete: bool
    blocking_workspaces: list[BlockingWorkspace] | None = None
    solo_workspaces: list[str]
    shared_workspace_memberships: int
    total_transactions: int
    total_planned_transactions: int


class AccountDeleteOut(BaseModel):
    """Output confirming account deletion."""

    message: str
    deleted_workspaces: list[str]


ImportConflictStrategy = Literal['rename', 'skip']


class FullImportIn(BaseModel):
    """What the import service takes: the parsed file and the name-conflict rule."""

    data: dict
    conflict_strategy: ImportConflictStrategy = 'rename'


class ImportResultOut(BaseModel):
    """Schema for import result."""

    imported_workspaces: int
    imported_accounts: int
    imported_budgets: int
    imported_categories: int
    imported_transactions: int
    imported_transfers: int
    imported_planned_transactions: int
    imported_recurring_transactions: int
    imported_bookmarks: int
    imported_favorites: int
    imported_tags: int
    imported_receipts: int
    files_not_restored: int
    skipped: dict[str, list[str]]
    renamed: dict[str, str]
