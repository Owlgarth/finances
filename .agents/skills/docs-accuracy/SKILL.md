---
name: docs-accuracy
description: Documentation editing conventions for Owlgarth Finances - accuracy sweeps (verify claims against source, census before editing, grep-gated done criteria, dead names to zero) and markdown mechanics (code-fenced trees, verbatim transcription, glyphs). Use when editing any README.md, docs/ or design/ markdown, running a documentation audit, or verifying a deletion left no dead references.
---

# Documentation Accuracy

The repo's docs (root `README.md`, `backend/README.md`, `frontend/README.md`, `docs/*`, `design/*`) describe code that keeps drifting. Two disciplines keep them trustworthy: every claim is verified against the source it describes (never against the old doc or the spec), and every edit is mechanically safe (whitespace, glyphs, pinned text). Doc riders - a doc paragraph whose semantics a code task changes - ride that code task, never a separate docs-only commit (rule lives in django-backend).

## Accuracy Sweeps

### Verify Against Source, Not the Old Doc

- Endpoint tables are built from the actual decorators (`@router.post`, `auth=JWTAuth()`, `@rate_limit*` layers) in the `api.py` source, not from the previous table - a blanket "all auth endpoints are unauthenticated" claim fell to one decorator check.
- Every documented symbol (component, hook, route, management command, env var, endpoint) is grepped for existence before it enters a doc. A ghost name sends readers hunting for code that is not there.
- A spec's discrepancy report can be stale - re-verify each "missing" claim against the file before editing (one audit listed 4 items the README already documented). The spec describes the file as the auditor saw it, not as it landed.
- A doc's measured-value table (contrast ratios, sizes, timings) is recomputed from its defining formula, and the rounding convention derived from the table's own verifiably-correct rows - a plausible-looking sibling row is the trap, not a proof, and copying its figures propagates the drift into every later row that aliases it (one contrast table pinned ~5.0:1 where the WCAG relative-luminance formula gave 6.48:1 because new rows copied drifted siblings).
- Docs that summarize sibling docs mirror their vocabulary exactly and describe their landed state: re-read the sibling's landed file, never the spec's pre-landing guess, and never coin a synonym - if backend/README.md says "2FA temp token", the summary row says "refresh and 2FA temp tokens", not "2FA login tokens".
- A doc task's own spec DRAFT is not the wording authority either: verify each drafted sentence clause-by-clause against the landed docstrings and tests, and reword a clause the landed code disproves to the code's own terms - a draft's "adjustments carry no items" fell to a test proving an adjustment CAN store a user item (only the remainder row never exists), so the doc used the model docstring's wording instead. Prefer the source's own vocabulary ("any item's explicit category") over a draft synonym the code never uses.
- Mirror a canonical authority (e.g. `docs/workflow.md` for workflow detail) with a pointer instead of forking its content; assert no number, TTL, or default the source does not pin.

### Dead Code Stays Undocumented

Components with zero imports, dead endpoints, and removed helpers are grep-gated to zero mentions in the final file (`Loading.tsx`, `ErrorMessage.tsx`, `SortableTh.tsx`, `decode_access_token` were the gated names). Documenting removal-backlog code re-rots the doc the day the backlog is executed.

### Census Before Edit, Grep-Gated Done

- Run every done-criterion grep BEFORE editing: it catches occurrences the spec's line numbers missed, proves which sections are already clean, and separates real work from already-done work.
- A "no remaining references to X" claim is verified with ONE repo-wide grep over every file type (code, all markdown trees, translation catalogs) - never by enumerating the references you already know and checking each is covered: an enumerated cross-reference check pronounced full legacy-import coverage while two dead mentions survived in `frontend/README.md`, caught only by a repo-wide census after the deletion had run.
- An edit that corrects a table's measured values (contrast figures, ratios, computed totals) re-derives every cell computed from those inputs - verdict columns, pairings, classifications - in the same edit: a contrast-table fix that left "AA ✓" verdicts true of the old, since-corrected figures cost a review cycle to catch.
- Done criteria are greps over the final file: required strings present, dead names to zero, em-dash count unchanged from baseline.
- `grep -c` counts lines; when the criterion is "zero refs", count occurrences (`grep -o ... | wc -l`) - one line can carry two tokens of the dead name. The same line-vs-token split resolves pin discrepancies the other way: when a gate pins a token COUNT (`grep -c EMAIL_MODE` = 3), a paragraph carrying two tokens on one physical line legitimately soft-wraps to meet it (single newlines are still one Markdown paragraph, sentence count intact). Wrapping to satisfy a line-count gate is mechanical; rewording content to inflate a count is gaming - never edit meaning to satisfy a gate.
- A tab in a POSIX ERE is a real byte, never `\t`: GNU grep's `grep -E` has no `\t` escape there and matches a literal letter `t`, so a "no tab" zero-gate written `\t` flags every line carrying the letter t and can never pass (one such gate printed 114 on a clean diff and cost a wasted re-edit round). Pass the byte itself - `$(printf '\t')` or ANSI-C `$'\t'` - the same mechanism the dash gates use for `$'\xe2\x80\x94'`.
- A grep gate tests contiguous text: if a gated phrase ("Start with sample data") lands split across a line break, re-wrap within the file's width (~78 chars) so the phrase is contiguous.
- A census over wrapped comment prose greps a line-split-tolerant pattern: code comments wrap at their author's width and cannot be re-wrapped to suit the grep, so a single-line phrase grep silently undercounts - one sweep's census pinned 22 sites in 10 files while the true count was 27 in 11, five sites surviving as a false "done". After the planned grep gates pass, re-run the census split-tolerant: grep the phrase's tail clause alone ("test runner," instead of "no test runner") or a line-split-tolerant pattern, and treat the broadened count as the real done criterion.
- A stale-name gate that keeps the deleted file as a FILE ARGUMENT (grep ... <removed-config>) exits 2 on every later run - missing-file argument error. The pass condition is ZERO MATCHES PRINTED, never an exit code: exit 1 is a clean no-match, exit 2 is a gate error, and only the printed matches distinguish a pass from a gate that never ran. (Sibling exit-2 trap, different cause: `--exclude-dir` after the `--` terminator, in `docker-infra`.)
- Dead-name zero-gates must plan for NEGATION phrasings: a doc that documents the removal ("there is no `tailwind.config.js`") legitimately CONTAINS the dead substring while stating its absence, so a naive zero-gate fails on correct prose. Enumerate the negation sentences up front as the whitelist; the pass condition stays ZERO MATCHES PRINTED beyond that whitelist with every printed line explained - never widen the pattern to skip them, or the gate goes deaf.
- General grep-gate mechanics - gates count comment text, exact-case identifiers, spec-vs-measure disagreements, pre-existence proofs - live in frontend-react's "Grep/lint done-criteria gates" rule; same discipline, code side.

### Links Are Anchors, Never Line Numbers

Anchor-based relative links (`../../backend/README.md#legacy-import-pre-redesign-data`) survive target drift - a heading moved from line 334 to 336 and the anchor link stayed valid where a line reference would have silently broken. Keep heading text stable when other docs anchor into it.

## Markdown Mechanics

### Code-Fenced Trees

- Count column positions before writing new rows or continuations - alignment is byte-consistent with the neighbors or the tree renders crooked.
- Verify leading whitespace with `repr()`, never by eye: the Read tool's display and spec snippets can both show `   │   │   ├──` prefixes the file does not have (its tree starts at column 0), and edit tools fuzzy-match leading whitespace while writing newStrings literally - three spurious spaces leaked into nine tree lines once and needed an assertion-checked script to repair. The fence's indentation in a spec or a rendered diff is display chrome, not file content:

```
frontend/
│   ├── components/      # column 0 - the file's actual tree
```

- A pinned tree comment that would run far past the tree's width (~115 chars against a ~50-char max) takes the spec's sanctioned short form; the detail moves to the prose/overview row.
- Pinned line lengths get the same script verification, whatever the file type: an authored line whose width is pinned - an env-template section header (root `example.env` pads `# --- Title ` + dashes to exactly 80 chars, `prod/.env.example` to 84) or a column-aligned fence row - is generated and length-checked with a Python one-liner BEFORE it lands in the file, never authored by eye and checked later.

### Verbatim Transcription

- When a plan pins doc content exactly, transcribe it character-for-character - including `×` (U+00D7) and `≠` (U+2260), which look like forbidden special chars but are NOT dashes; the ban covers U+2014/U+2013 only.
- When a doc's fenced block mirrors landed CODE (a design doc transcribing the real `@font-face` rules), transcribe mechanically: extract the block from the source file by line address (sed/awk), land it in the doc, and prove byte-identity with a diff - never hand-paste through an editor. In a file holding multiple fenced blocks, locate the target block by matched open/close pairs (stop at the FIRST closing fence after the opener), never first-open-to-last-close - that span swallows sibling blocks plus the prose between them as one "block".
- Spec-verbatim fragments stay byte-identical through paragraph rewrites: rebuild the surrounding prose, never re-type the pinned fragment. A balanced diff (equal insertions/deletions) proves nothing was reflowed.
- When a spec's prose disagrees with its own fenced content or its gate commands, the fence/gate wins: prose said "15-line block" while the spec's own fence enumerated 16 - transcribe the fence verbatim (no gate counts lines). The fenced content is the pinned intent; the prose around it is only a description.

### Glyphs and Dashes

- Pre-existing non-dash glyphs (`→`, `·`, `…`, box-drawing `│ ├ └`) are legitimate - preserve them; do not "clean them up" to ASCII.
- An edited line that CARRIES a pre-existing dash re-emits it in its `+` twin, so `git diff -U0 | LC_ALL=C grep -P '^\+.*\xe2\x80\x94'` flags correct edits too - the authoritative gate is added=removed dash-line counts plus per-file dash-count equality before/after. Byte-form grep mechanics under `LC_ALL=C`: the `\x{2014}` codepoint spelling errors in the C locale, and the single-quoted `'\xe2\x80\x94'` spelling is a SILENT NO-OP on GNU grep (BRE has no `\xHH` escapes - it hunts a literal backslash string and matches nothing, in every file). Use the ANSI-C form `grep -o $'\xe2\x80\x94'`, cross-checkable against the direct UTF-8 character and `grep -oP`; see the locale-pairing rule in frontend-react's "Grep/lint done-criteria gates".
- For `.md` files, `git diff --stat` insertions/deletions equality is the authoritative balance gate: `git diff | grep -cE "^[+-][^+-]"` undercounts markdown because changed list lines render as `--`/`+-` and fail the second-char guard (returned 24 vs 30 on one sweep).
- Better than balancing glyph lines: anchor the edit so glyph-carrying lines never enter the diff at all. Anchor on a unique adjacent line pair instead of the glyph line itself, and keep edit-boundary lines byte-identical in oldString/newString so git renders them as context, not -/+ pairs - a prod env-template insertion anchored on the `EMAIL_HOST=`/`EMAIL_PORT=587` pair so an 84-char dash header never became a diff line, keeping the dash-count gate trivially clean.
