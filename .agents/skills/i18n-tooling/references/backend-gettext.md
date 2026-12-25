# Backend gettext catalogs (backend/locale/<lang>/LC_MESSAGES/django.po)

The procedure - `makemessages`, the plural-header restoration, `compilemessages`,
the single-message hand edit - lives in `docs/i18n.md` (Backend gettext workflow).
This file carries the engineering rules for editing and verifying the catalogs
themselves. A `.po` catalog is a machine target, never a hand-edit or grep target:
gettext wraps entries across physical lines (a long msgid sits on three lines with
the text split mid-sentence), so byte-level tooling, not line-oriented grep, is the
interface.

## Count with msgfmt, never grep

A catalog's entry count is not a line count. Multiline msgids and plural blocks
defeat every line-oriented reading - three grep passes on one catalog reported 163,
266 and 265 entries for the same file, and each wrong count set plan scope before
any edit started. Count state with `msgfmt --statistics` (in the api container via
`./dev.sh manage` contexts - the host has no gettext binaries) and cross-check any
scripted count with a multiline-aware gettext parser, never with `grep -c`.

Emptiness is the same trap one query over: an entry whose msgstr reads `msgstr ""`
may be filled by a continuation line on the next physical line, so a line-oriented
`msgstr ""` grep invents gaps in a fully translated catalog - judge emptiness by the
`msgfmt --statistics` untranslated count or a block parser, never the grep, or the
plan orders catalog work that is already done and a re-add ships a duplicate msgid.

## Bulk translation is a script applier, never a hand edit

Filling many `msgstr` blocks by hand-editing a 1500+ line catalog blows the context
budget (a historical hand-edit pass overran by ~25k tokens) and invites msgid byte
drift. Fill in bulk with a script that keys each replacement on the UNESCAPED msgid
and refuses to write unless every replacement passes per-entry gates: placeholder
parity with the msgid, a typographic-dash scan, trailing-space parity, and exactly
one match per input key. A silent partial application is the failure the gates
exist for.

## Prove the result by structural invariants

A translation pass is proven by invariants over the final diff, never by reading
the diff: msgid multiset identical to HEAD, flags and comment blocks identical to
HEAD, zero empty msgstr, and `git diff --numstat` showing exactly the intended
number of changed msgstr lines. A corrupted or partial catalog passes visual review
unread - the invariants are the review.

## msgfmt inside a container writes to /dev/null

Verify a catalog with `msgfmt --check -o /dev/null`, never bare `msgfmt --check
<file>`: bare msgfmt compiles a root-owned `messages.mo` into the working directory
(backend/), which the `backend/locale/**/*.mo` gitignore does not cover and leaves
a stray artifact to clean by hand.

## Term-choice hierarchy

Choose the translation for a new term by hierarchy: the backend catalog's own
landed translations first, the frontend catalogs for the same language second, and
a flagged coinage only for jargon the UI never renders. Skipping the hierarchy
gives one object two user-visible names in one language.

## Plan-supplied msgstrs are drafts

A plan's translation blocks are unexecuted content, exactly like its code
snippets: re-read every msgstr a plan supplies against the destination catalog's
established terminology and basic grammar before landing it. Every existing gate
passes syntactically valid nonsense - msgfmt, compilemessages and the structural
invariants check shape, not meaning - so one duplicated word ships straight to
every user of that language.
