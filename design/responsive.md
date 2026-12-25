# Responsive Layout System

> Three-breakpoint layout — sidebar on desktop/tablet, bottom nav on mobile.
> All styling uses the Architectural Ledger tokens from `tokens.md`.

---

## Breakpoints

Boundaries snap to Tailwind's `sm` (640px) and `lg` (1024px) screens so JS and CSS can never
disagree at a boundary pixel. The **single source of truth** is
`frontend/src/hooks/useBreakpoint.ts` (`useBreakpoint()` → `{ isMobile, isTablet, isDesktop }`);
in CSS, mobile = `max-sm:`, desktop = `lg:`. Never write ad-hoc width media queries.

| Name | Range | JS / CSS | Sidebar | Navigation |
|---|---|---|---|---|
| Mobile | `<640px` | `isMobile` / `max-sm:` | Hidden | Bottom Navigation (fixed) |
| Tablet | `640–1023px` | `isTablet` | `56px` icon-only, collapsed | Sidebar (icons + tooltips) |
| Desktop | `≥1024px` | `isDesktop` / `lg:` | `240px` full | Sidebar (icons + labels) |

Input-device concerns (hover reveals, hit areas) key on `useIsTouch()` (`pointer: coarse`),
not viewport width — a narrow desktop window keeps hover; a landscape tablet gets touch
behavior.

---

## Sidebar Styling

The sidebar uses Architectural Ledger tokens — no shadows, borders for structure only.

```css
/* Desktop sidebar */
.sidebar {
  background-color: var(--color-surface);       /* bg-surface */
  border-right: 1px solid var(--color-border);  /* border-r border-border */
  width: 240px;
  position: fixed;
  top: 0;
  left: 0;
  bottom: 0;
  z-index: 300;
}
```

### Nav Item States

| State | Styling |
|---|---|
| Active | `bg-surface-hover border-l-2 border-primary text-text` |
| Inactive | `text-text-muted hover:text-text hover:bg-surface-hover` |
| Hover | `bg-surface-hover` |

### Breakpoint Behavior

```css
/* Tablet: collapse sidebar */
@media (max-width: 1024px) and (min-width: 641px) {
  .sidebar { width: 56px; }
  .sidebar-label { display: none; }   /* labels, breadcrumb text, user name */
  .main-area { margin-left: 56px; }
}

/* Mobile: hide sidebar entirely */
@media (max-width: 640px) {
  .sidebar { display: none; }
  .main-area { margin-left: 0; padding-bottom: 72px; } /* clear bottom nav */
  .bottom-nav { display: flex; }
}
```

---

## Layout Behavior by Breakpoint

### Desktop (≥1025px)

- Full 240px sidebar: `bg-surface border-r border-border` — brand, context selectors, nav labels, user footer
- Main content area: `margin-left: 240px`
- Page content padding: `24px` outside plus `24px` inside from 640px up, content at most `1024px` wide
- Balance cards: `minmax(190px, 1fr)` — typically 3 per row
- Major section spacing: `56–64px`
- Table row height: **32px** strict (`h-8`)

### Tablet (641–1024px)

- Sidebar collapses to `56px` — icons only, no labels; `bg-surface border-r border-border` preserved
- Workspace selector: icon only (no workspace name)
- User avatar shown, name hidden
- Nav items: icon only; a title tooltip shows the label. Account and budget sub-rows do not render in the rail at all - the six-row caps and View-all links apply to the expanded sidebar only
- Main content area: `margin-left: 56px`
- Page content padding: `24px` outside plus `24px` inside from 640px up, content at most `1024px` wide
- Balance cards: typically 2 per row
- Table row height: **32px** strict (`h-8`)

### Full-width tables (640px up)

Tables go edge to edge from **640px** up, for as long as the page padding still takes width away from them:

| Sidebar | Tables are full width | From this width on |
|---|---|---|
| collapsed (56px) | 640px to 1127px | normal card with borders |
| expanded (240px) | 640px to 1311px | normal card with borders |

Why these numbers and not one fixed 1200px: content is at most 1024px wide and has 48px of padding, so it needs 1072px of space beside the sidebar. 1072 + 56 = 1128 and 1072 + 240 = 1312. A fixed 1200px would switch too late with a collapsed sidebar and too early with an expanded one.

Two more parts of the rule:
- Only the table goes full width. Title, tabs, filters and totals keep their padding.
- When a side panel is open the table keeps its normal card.

Phones (below 640px) do not change.

### Mobile (≤640px)

- Sidebar hidden entirely
- Bottom Navigation replaces sidebar (see below)
- Current context (the activity pages' month + sole filtered account) shows only via the page-header breadcrumb
- Page-header account actions (search + profile icon buttons) are phone-only via CSS (`sm:hidden`), not a layout branch: every page header renders the pair, and from 640px up it is hidden. The profile button opens the account menu sheet (overflow destinations + workspace/user controls); the provider wraps the layout's single tree (one subtree at every width - the phone/desktop chrome is CSS-gated, not a JS branch) so the context survives a 640px crossing
- Planned's view switch is CSS-gated in both directions: the segmented row is `hidden sm:block`, and below 640px a phone-only recurring-rules icon button in the page header (`sm:hidden`) toggles the same `?view=` param
- Main content area: full width, `padding-bottom: 72px` to clear bottom nav
- Page content padding: `16px`
- Balance cards: 1 per row (full width) or 2 narrow
- Page header wraps: title on first line, actions row below
- Paired filter inputs (date range, amount range) in the filter editor panels: below `sm` the pair cannot share one line, so each `w-full` input claims its own full line (`w-full` doubles as `basis-full`) and the separator between the two inputs hides; at `sm` and up the row stays a single line (the wrap is gated by `max-sm:flex-wrap`; landed in `components/filters/DateRangeEditor.tsx` and `components/filters/AmountRangeEditor.tsx`)
- Tables: horizontal scroll on overflow — do not truncate amount columns; row height remains **32px** strict
- Modals: full-screen sheet from bottom (see Modal Behavior below)
- Major section spacing: reduced to `32px`

---

## Bottom Navigation (Mobile)

Fixed at the bottom of the viewport. Uses Architectural Ledger tokens.

```css
.bottom-nav {
  display: none; /* shown only on mobile */
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  height: 56px;
  background-color: var(--color-surface);       /* bg-surface */
  border-top: 1px solid var(--color-border);     /* border-t border-border */
  z-index: 300; /* z-bottom-nav */
}
```

| Nav Item State | Styling |
|---|---|
| Active | `text-primary`, Lucide icon + label |
| Inactive | `text-text-muted`, Lucide icon + label (labels always shown — no layout shift on tab change; matches `components.md` §19) |
| Hover / Tap | `active:` press feedback |

Each nav item is a 44×44px minimum touch target. Icons are Lucide at 20px (`h-5 w-5`), 1.5px
stroke — the one deliberate size exception to the global 14px icon rule.
Implementation: `frontend/src/components/layout/BottomNav.tsx` (bar + FAB navigating to the
`/new` create page; slots Home / Activity / Accounts / Budgets, no More tab). The account menu sheet
(`AccountMenuSheet.tsx` - overflow destinations plus workspace/user controls) is opened
from the page-header profile button through `AccountMenuContext`.

---

## Modal Behavior on Mobile

On mobile, modals slide up as a bottom sheet rather than appearing as a centered overlay. Uses `rounded-sm` (4px) on top corners — not `rounded-xl`.

```css
/* Desktop: centered overlay with border */
.modal-panel {
  background-color: var(--color-surface);       /* bg-surface */
  border: 1px solid var(--color-border);         /* border border-border */
  border-radius: 4px;                            /* rounded-sm */
}

/* Mobile: bottom sheet */
@media (max-width: 640px) {
  .modal-overlay { align-items: flex-end; padding: 0; }
  .modal-panel {
    width: 100%;
    border-radius: 4px 4px 0 0;                  /* rounded-sm top corners only */
    border: 1px solid var(--color-border);         /* border border-border */
    max-height: 92dvh;
    overflow-y: auto;
    animation: slideUp 0.12s cubic-bezier(0.32, 0.72, 0, 1);
  }
}
@keyframes slideUp {
  from { transform: translateY(100%); }
  to   { transform: translateY(0); }
}
```

No shadows on any breakpoint. The `border border-border` provides visual separation from the backdrop.

---

## Touch Targets

All interactive elements on mobile must meet a minimum touch target of **44×44px**, even if the visual element is smaller.

```css
/* Hit-area expansion for small actions (responsive.md recipe): visual size
   unchanged, tappable area grows 8px per side. On a coarse pointer the tap
   area never drops under the 44px touch-target floor: the halo centers on
   the action and grows to 44x44 when the action plus its halo is smaller. */
@layer utilities {
  .touch-hit { position: relative; }
  .touch-hit::after { content: ''; position: absolute; inset: -8px; }
  @media (pointer: coarse) {
    .touch-hit::after {
      inset: 50% auto auto 50%;
      translate: -50% -50%;
      width: max(calc(100% + 16px), 44px);
      height: max(calc(100% + 16px), 44px);
    }
  }
}
```

| Element | Min Touch Target |
|---|---|
| Nav items (sidebar + bottom) | `44×44px` |
| Table row actions | `44×44px` (padding around icon) |
| Buttons | `44×44px` min height/width |
| Form inputs | `44px` min height |
| Chips / tags | `44px` min height when interactive |

The expansion above ships as the `.touch-hit` utility (`index.css`), which on a coarse pointer
never lets the tap area fall under the 44×44px floor; shared button classes (`formStyles.ts`)
carry `pointer-coarse:min-h-[44px]` and `SegmentedControl` carries `max-sm:min-h-[44px]`.

### Mobile input font-size exception

On mobile (`<640px`), **all text-entry controls render at 16px** regardless of the type
scale — iOS Safari zooms the page when focusing any control below 16px. This is a deliberate,
global exception applied once in `index.css` (`!important`, to beat `text-xs` utilities).
Do not "fix" individual inputs back down.

---

## Content Density Across Breakpoints

| Element | Desktop | Tablet | Mobile |
|---|---|---|---|
| Table row height | `32px` strict (`h-8`) | `32px` strict (`h-8`) | `32px` strict (`h-8`) |
| Category chips | Always visible | Always visible | May be hidden; show on expand |
| Row actions | Inline / hover-revealed | Inline | Hidden; **row tap opens an action sheet** (`ActionSheet`) — hover reveals are never rendered on touch |
| Major section spacing | `56–64px` | `48px` | `32px` |
| Page content padding | `24px` outside + `24px` inside, content max `1024px` | `24px` outside + `24px` inside, content max `1024px` | `16px` |
| Balance card columns | 3 | 2 | 1–2 |
| Sidebar width | `240px` | `56px` (icons only) | Hidden |
| Modal style | Centered, `rounded-sm`, `border border-border` | Centered, `rounded-sm` | Bottom sheet, `rounded-sm` top corners |

> **Note:** Table row height is **always 32px** across all breakpoints. The Architectural Ledger aesthetic prioritizes data density — rows do not expand on mobile.
