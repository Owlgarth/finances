# API Errors and Toasts

Part of the `frontend-react` skill. Read before toasting in a catch block, extracting an API error message, or wiring error and success toast UX.

## API Error Message Extraction

Every API-error toast or handler extracts its message with
`getApiErrorMessage(error, t('uploadFailed'))` from `utils/errors.ts` - it wraps
`axios.isAxiosError` and reads `response.data.detail`, returning the fallback when either
is missing. Ninja 422 details arrive as an array of field-error objects; the helper joins
their (server-translated) msg strings into one '; '-separated line and falls back when the
array yields nothing - call sites never hand-roll array handling:

```typescript
onError: (error) => toast.error(getApiErrorMessage(error, t('uploadFailed')))
```

Never hand-roll `(error as { response?: { data?: { detail?: string } } })` casts or
`error: any` at call sites - the helper is the single seam, and it keeps the error
parameter typed as `unknown`.

**Blob responses never have a parsed body.** On `responseType: 'blob'` requests the
error response body arrives as a Blob (axios never parses it as JSON), so
`getApiErrorMessage`'s `response.data.detail` read always finds nothing. Branch on
the HTTP status first (`axios.isAxiosError(error)` + `error.response?.status`, e.g.
404 -> "no longer available", 503 -> "storage unavailable"), then fall through to
the generic helper. Exemplar: `attachmentDownloadErrorMessage` in
`utils/attachments.ts`.

**A shared blob-export helper parses the error body for a `detail` and owns every toast.**
Blob bodies can still be READ: `await error.response.data.text()` then `JSON.parse` recovers
the Ninja `{ detail: string }` shape when present, falling back to status-aware messages -
the parsing sibling of the status-first branch above. The helper shape: `runBlobExport(fetchBlob, options)`
(`utils/blobExport.ts`) takes every user-facing string PRE-TRANSLATED from the caller (utils
own no translation keys, so callers keep their own namespaces and zero i18n edits ship),
owns the optional loading toast, the success toast, and the error toast, and NEVER throws -
callers keep only their `isExporting` state with plain set-before/set-after around the call,
no try/finally. It honors `triggerBrowserDownload`'s revoke-free contract by revoking the URL
it mints itself.

**Match a server error response by status code plus body shape, never by message text.** The backend translates error copy per request language (en/uk/pl) and anti-enumeration endpoints send deliberately identical text for every address, so a string-matched sentence breaks the moment copy is reworded or rendered in another language - the response's shape (status + which body key is present) is the only stable signal. Render the server's message as received (it arrives already translated; the `frontend-react` UI-text rules and `auth-security`'s anti-enumeration contract both depend on this) instead of re-keying or matching it, and check which body key the endpoint actually uses before reaching for the shared helper: `getApiErrorMessage` reads only `detail`, while the register 400 keys `error` - reusing the shared helper there silently falls back to the generic message, so the endpoint gets a dedicated reader. Exemplar: `registerErrorBody` in `pages/Register.tsx` (the taken-email branch: `status === 400` plus a string `error` body, message displayed as received).

## Avoid Duplicate Toasts

Before adding error toasts in a catch block, check whether the called function already shows toasts (e.g., the shared delete hooks - `useRecurringRuleDelete` owns its error/success toasts, and auth pages render `FormError` themselves since `AuthContext` rejects with the raw API error instead of toasting). If so, the catch only prevents unhandled rejection; an empty catch needs a comment for ESLint's `no-empty`:

```typescript
} catch {
  // Error already displayed by the page's FormError
} finally {
  setIsSubmitting(false);
}
```

When a catch block exists only to swallow the error (no inspection), use the optional catch binding `catch { ... }` rather than `catch (e)`/`catch (_e)` - no unused binding, satisfies `@typescript-eslint/no-unused-vars` without underscore noise.

**No success toast when the visual change IS the feedback.** A mutation whose effect is immediately visible on screen (an optimistic reorder re-rendering the list) skips the success toast entirely - three rapid clicks must not stack toasts. Errors still get exactly one `toast.error(getApiErrorMessage(...))`; only the success channel is conditionally silent.

