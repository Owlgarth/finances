# i18next ESLint Rule Config

Detailed patterns for `i18next/no-literal-string` in `frontend/eslint.config.js`. Read this when a change edits the rule's config or must silence a `no-literal-string` finding; the core SKILL.md carries the rest of the toolchain rules.

`i18next/no-literal-string` (warn) is configured in `frontend/eslint.config.js`:

- String patterns are full-match anchored (the plugin appends `^pattern$`), so a prefix exclusion needs `^Owlgarth.*`, not `Owlgarth`.
- `words.exclude` REPLACES the plugin defaults, never extends them: restate digits, punctuation, and ALL-CAPS words when adding to it.
- The floor is ZERO: the historical 12-warning false-positive baseline was eliminated by hoisting, and `eslint.config.js` documents that any new warning is a regression. Fix a new finding by hoisting the literal out of the JSX expression container into a module-level const/helper, or by routing genuinely rendered text through `t()` - never by `eslint-disable`, and never by widening `words.exclude`, which would also silence those same words in genuine UI positions.
- Why hoisting is the sanctioned silence: in jsx-only mode the rule flags only literals lexically inside a JSX expression container, skips `t(...)` callees (ONLY the unaliased `t` - an aliased `tBookmarks('key')` is flagged in every JSX position; authoring rule in `frontend-react`), and skips non-`+` binary comparisons - a module-level const is structurally invisible while the rule stays fully armed inside JSX. UPPER_SNAKE authored literal consts (`DETAIL_TABS`) are VariableDeclarator-skipped in any position.
- The re-fire trap: a string literal passed as an argument of a non-excluded callee INSIDE JSX re-fires the rule (the `list('item-', i)` shape) - hoist an object-returning helper (`itemDomIds(i)`) instead of a string-suffix helper. Before converting a flagged site, verify what it renders: labels already resolved through `t()` are pure hoists with zero catalog edits.
- The plugin's TypeScript contextual-literal-union escape is dead under this config - linting runs non-type-checked, so a string-literal-typed argument stays flagged. Do not reach for it.
