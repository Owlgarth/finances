"""Attachment storage logic for transactions (receipt images/PDFs).

Bytes live in the private media bucket; rows hold metadata only. Every
storage interaction goes through common.storage.StorageService, so this
module stays testable with the service mocked and degrades to a 503 when
S3 storage is disabled.
"""

from __future__ import annotations

import logging
import uuid
from urllib.parse import quote

from django.conf import settings
from django.db import transaction as db_transaction
from django.utils.translation import gettext as _

from common.storage import StorageService
from transactions.exceptions import (
    AttachmentFileMissingError,
    AttachmentNotFoundError,
    AttachmentStorageUnavailableError,
    AttachmentTypeError,
)
from transactions.models import Transaction, TransactionAttachment

logger = logging.getLogger(__name__)

ALLOWED_CONTENT_TYPES = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/heic': '.heic',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
}
MAX_ATTACHMENT_SIZE_MB = 15
MAX_ATTACHMENTS_PER_TRANSACTION = 10
DOWNLOAD_URL_EXPIRY_SECONDS = 300
# The width of TransactionAttachment.filename and ReceiptCapture.filename; an
# import entry with a longer (or non-string) filename cannot round-trip.
MAX_FILENAME_LENGTH = 255


class AttachmentService:
    @staticmethod
    def _media_bucket() -> str:
        # Defined in settings only when USE_S3_STORAGE is true.
        return getattr(settings, 'S3_BUCKET_MEDIA', '')

    @staticmethod
    def _build_key(workspace_id: int, transaction_id: int, content_type: str) -> str:
        ext = ALLOWED_CONTENT_TYPES[content_type]
        return f'attachments/{workspace_id}/{transaction_id}/{uuid.uuid4().hex}{ext}'

    @staticmethod
    def validate_content_type(file) -> str:
        """The lowercased content type of an upload; AttachmentTypeError when it is not allowed."""
        content_type = (file.content_type or '').lower()
        if content_type not in ALLOWED_CONTENT_TYPES:
            raise AttachmentTypeError()
        return content_type

    @staticmethod
    def store_file(key: str, content, content_type: str) -> str:
        """Write bytes to the media bucket and return the stored key.

        Raises AttachmentStorageUnavailableError when nothing was written: storage
        is disabled or the upload failed (StorageService.save_file returns None
        for both).
        """
        stored_key = StorageService.save_file(
            AttachmentService._media_bucket(),
            key,
            content,
            content_type=content_type,
        )
        if stored_key is None:
            raise AttachmentStorageUnavailableError()
        return stored_key

    @staticmethod
    def fetch_file(key: str) -> bytes | None:
        """Read an object from the media bucket (None when storage is off or the object is missing)."""
        return StorageService.get_file(AttachmentService._media_bucket(), key)

    @staticmethod
    def storage_enabled() -> bool:
        """Whether S3 storage is configured."""
        return StorageService._is_enabled()

    @staticmethod
    def get_attachment(trans: Transaction, attachment_id: int) -> TransactionAttachment:
        """Fetch an attachment scoped to the transaction, or raise AttachmentNotFoundError."""
        attachment = trans.attachments.filter(id=attachment_id).first()
        if not attachment:
            raise AttachmentNotFoundError()
        return attachment

    @staticmethod
    def upload(user, trans: Transaction, file) -> TransactionAttachment:
        """Store the file in the media bucket and record its metadata."""
        if not AttachmentService.storage_enabled():
            raise AttachmentStorageUnavailableError()
        content_type = AttachmentService.validate_content_type(file)
        if trans.attachments.count() >= MAX_ATTACHMENTS_PER_TRANSACTION:
            raise AttachmentTypeError(f'A transaction can have at most {MAX_ATTACHMENTS_PER_TRANSACTION} attachments')

        key = AttachmentService._build_key(trans.workspace_id, trans.id, content_type)
        stored_key = AttachmentService.store_file(key, file.read(), content_type)

        return TransactionAttachment.objects.create(
            transaction=trans,
            file_key=stored_key,
            filename=file.name or 'receipt',
            content_type=content_type,
            size=file.size,
            uploaded_by=user,
        )

    @staticmethod
    def list_metadata(trans: Transaction) -> list[dict]:
        """Attachment metadata for listing (no URLs - downloads go through the API)."""
        return [
            {
                'id': a.id,
                'filename': a.filename,
                'content_type': a.content_type,
                'size': a.size,
                'created_at': a.created_at,
                'extraction_status': a.extraction_status,
                'extraction_error': a.extraction_error,
            }
            for a in trans.attachments.all()
        ]

    @staticmethod
    def download(trans: Transaction, attachment_id: int) -> tuple[TransactionAttachment, bytes]:
        """Fetch an attachment's metadata and stored bytes for API download.

        Raises AttachmentStorageUnavailableError when storage is off and
        AttachmentFileMissingError when the stored object is gone (the
        metadata row stays - only the bytes are unreachable).
        """
        attachment = AttachmentService.get_attachment(trans, attachment_id)
        if not StorageService._is_enabled():
            raise AttachmentStorageUnavailableError()
        content = StorageService.get_file(AttachmentService._media_bucket(), attachment.file_key)
        if content is None:
            raise AttachmentFileMissingError()
        return attachment, content

    @staticmethod
    def content_disposition(filename: str) -> str:
        """RFC 6266/5987 Content-Disposition value for a user-controlled filename.

        ASCII-only fallback param plus a UTF-8 extended param - upload names are
        arbitrary user input, so they must never reach the header raw.
        """
        fallback = ''.join(c if 32 <= ord(c) < 127 and c not in '"\\' else '_' for c in filename) or 'attachment'
        return f'attachment; filename="{fallback}"; filename*=UTF-8\'\'{quote(filename, safe="")}'

    @staticmethod
    @db_transaction.atomic
    def delete(trans: Transaction, attachment_id: int) -> None:
        """Delete the row and its storage object."""
        attachment = AttachmentService.get_attachment(trans, attachment_id)
        file_key = attachment.file_key
        attachment.delete()
        AttachmentService.delete_storage_objects([file_key])

    @staticmethod
    def storage_keys_for_transactions(transaction_queryset) -> list[str]:
        """The storage keys of every attachment under the given transactions.

        Collect only: the workspace-wide deletion sweep deletes these after
        its transaction commits (delete_workspace_financial_records registers
        the sweep with on_commit). Call BEFORE the transaction rows are gone -
        afterwards their attachment keys are unreachable.
        """
        return list(
            TransactionAttachment.objects.filter(transaction__in=transaction_queryset).values_list(
                'file_key', flat=True
            )
        )

    @staticmethod
    def delete_storage_for_transactions(transaction_queryset) -> None:
        """Remove storage objects for every attachment under the given transactions.

        Call BEFORE deleting the transactions - the FK cascade removes the
        metadata rows, and S3 objects would otherwise be orphaned. Single-
        transaction deletes use this directly; the workspace-wide sweep
        instead collects the keys here and defers the deletion past its
        transaction commit.
        """
        AttachmentService.delete_storage_objects(AttachmentService.storage_keys_for_transactions(transaction_queryset))

    @staticmethod
    def delete_storage_objects(keys: list[str]) -> None:
        """Delete each key from the media bucket; no-op without keys or without storage."""
        if not keys or not StorageService._is_enabled():
            return
        bucket = AttachmentService._media_bucket()
        for key in keys:
            StorageService.delete_file(bucket, key)

    # --- Extraction ---

    @staticmethod
    def read_bytes(attachment: TransactionAttachment) -> bytes | None:
        """Fetch the stored file bytes (None if storage is off or the object is missing)."""
        return AttachmentService.fetch_file(attachment.file_key)

    @staticmethod
    def dispatch_extraction(attachment: TransactionAttachment) -> None:
        """Mark the attachment pending and enqueue the extraction task."""
        from transactions.tasks import extract_attachment

        attachment.extraction_status = TransactionAttachment.EXTRACTION_PENDING
        attachment.extraction_error = ''
        attachment.save(update_fields=['extraction_status', 'extraction_error'])
        extract_attachment.delay(attachment.id)

    @staticmethod
    def mark_extraction_done(attachment: TransactionAttachment, result: dict) -> None:
        attachment.extraction_status = TransactionAttachment.EXTRACTION_DONE
        attachment.extraction_result = result
        attachment.extraction_error = ''
        attachment.save(update_fields=['extraction_status', 'extraction_result', 'extraction_error'])

    @staticmethod
    def mark_extraction_failed(attachment: TransactionAttachment, message: str) -> None:
        attachment.extraction_status = TransactionAttachment.EXTRACTION_FAILED
        attachment.extraction_error = message
        attachment.save(update_fields=['extraction_status', 'extraction_error'])

    # --- GDPR export/import ---

    @staticmethod
    def export_for_transaction(trans: Transaction) -> list[dict]:
        """Attachment metadata + base64 content for the GDPR export.

        With storage disabled (or an object missing) `content_b64` is None —
        the metadata still documents that the attachment existed.
        """
        import base64

        bucket = AttachmentService._media_bucket()
        result = []
        for a in trans.attachments.all():
            content = StorageService.get_file(bucket, a.file_key) if StorageService._is_enabled() else None
            result.append(
                {
                    'filename': a.filename,
                    'content_type': a.content_type,
                    'size': a.size,
                    'content_b64': base64.b64encode(content).decode('ascii') if content is not None else None,
                }
            )
        return result

    @staticmethod
    def import_for_transaction(
        user,
        trans: Transaction,
        attachments_data: list[dict],
        skipped_errors: list[str] | None = None,
        workspace_name: str | None = None,
    ) -> int:
        """Recreate attachments from a GDPR export.

        Skips entries without content, over the upload size cap, with malformed
        base64, or when storage is off — the same limits `upload` enforces.
        A hand-edited entry whose `content_b64` is not a string, or whose
        filename is not a string or exceeds MAX_FILENAME_LENGTH, cannot be
        stored at all: it skips with a report line appended to `skipped_errors`
        (when given, with `workspace_name` as the %(name)s value) instead of
        TypeErroring or DataErroring inside the import's atomic block.
        """
        import base64
        import binascii

        if not StorageService._is_enabled():
            return 0
        max_bytes = MAX_ATTACHMENT_SIZE_MB * 1024 * 1024
        created = 0
        for att in attachments_data or []:
            content_b64 = att.get('content_b64')
            content_type = (att.get('content_type') or '').lower()
            if not content_b64 or content_type not in ALLOWED_CONTENT_TYPES:
                continue
            # A truthy non-string would TypeError on the length check below -
            # one hand-edited entry must not roll back the whole import.
            if not isinstance(content_b64, str):
                if skipped_errors is not None:
                    skipped_errors.append(_('%(name)s: attachment has invalid content_b64') % {'name': workspace_name})
                continue
            # 4/3 base64 expansion: a compliant payload can't exceed this.
            if len(content_b64) > max_bytes * 4 // 3 + 4:
                continue
            try:
                content = base64.b64decode(content_b64, validate=True)
            except (binascii.Error, ValueError):
                continue
            if len(content) > max_bytes:
                continue
            # Checked before the storage write so a skipped entry leaves no
            # stored object behind; the column is CharField(max_length=255).
            filename = att.get('filename') or 'receipt'
            if not isinstance(filename, str) or len(filename) > MAX_FILENAME_LENGTH:
                if skipped_errors is not None:
                    skipped_errors.append(_('%(name)s: attachment has invalid filename') % {'name': workspace_name})
                continue
            key = AttachmentService._build_key(trans.workspace_id, trans.id, content_type)
            stored_key = StorageService.save_file(AttachmentService._media_bucket(), key, content, content_type)
            if stored_key is None:
                continue
            TransactionAttachment.objects.create(
                transaction=trans,
                file_key=stored_key,
                filename=filename,
                content_type=content_type,
                size=len(content),
                uploaded_by=user,
            )
            created += 1
        return created
