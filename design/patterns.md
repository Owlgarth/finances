# UI Patterns

> Motion, empty states, loading/skeleton, toasts, dropdowns, z-index scale, tooltips, scrollbars, keyboard navigation, file upload/download, stepper/wizard.
> All colors reference `--color-*` CSS variables defined in `tokens.md`. All icons reference **Lucide Icons** exclusively (14px, 1.5px stroke weight). Zero shadows.

---

## 1. Motion & Transitions

Speed is the priority. Every transition must feel instant.

### Duration Scale

```css
:root {
  --duration-instant: 80ms;   /* button press, active state */
  --duration-fast:    120ms;  /* modal open, dropdown open */
  --duration-normal:  150ms;  /* hover color, toast enter */
  --ease-out: cubic-bezier(0.32, 0.72, 0, 1);   /* entrances */
  --ease-in:  cubic-bezier(0.4, 0, 0.2, 1);     /* exits */
  --ease-standard: cubic-bezier(0.2, 0, 0, 1);  /* continuous */
}
```

### Transition Table

| Action | Duration | Easing | Properties |
|---|---|---|---|
| Modal open | `120ms` | `ease-out` | `transform, opacity` |
| Modal close | `80ms` | `ease-in` | `transform, opacity` |
| Bottom sheet slide up | `120ms` | `ease-out` | `transform` |
| Dropdown open | `100ms` | `ease-out` | `opacity, transform` |
| Dropdown close | `80ms` | `ease-in` | `opacity` |
| Hover (color/bg) | `150ms` | `ease` | `background, color, border-color` |
| Button press (scale) | `80ms` | `ease` | `transform` |
| Toast enter | `150ms` | `ease-out` | `transform, opacity` |
| Toast exit | `100ms` | `ease-in` | `opacity` |
| Focus ring | `100ms` | `ease` | `outline-color, outline-offset` |
| Sidebar collapse | `150ms` | `ease-standard` | `width` |
| Page/screen change | `0ms` | — | Instant swap, no animation |
| Progress bar fill | `150ms` | `ease` | `width` |

### Rules

- **Maximum duration: 200ms.** No UI transition may exceed this.
- No entrance animations on initial page load — content appears instantly.
- Prefer `transform` + `opacity` over layout-triggering properties (`width`, `height`, `top`).
- **No shadow animations.** Shadows do not exist in this system — do not animate `box-shadow` for elevation changes. Use `border-color` transitions instead (e.g., `border-border` → `border-border-focus`).
- Disable all motion when `prefers-reduced-motion: reduce` is active:

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
  }
}
```

---

## 2. Empty States

Appear when a page or section has no data. Must feel intentional, not broken.

### Layout

```html
<div class="flex flex-col items-center justify-center py-16 text-center">
  <!-- Lucide icon -->
  <Receipt class="text-text-muted/30" size={48} strokeWidth={1.5} />

  <h3 class="text-sm font-semibold text-text-muted mt-4">
    No transactions yet
  </h3>
  <p class="text-[13px] text-text-muted mt-1.5 max-w-[280px] leading-relaxed">
    Add your first transaction to start tracking your spending.
  </p>
  <button class="mt-5 bg-primary text-white
                 px-3 py-1.5 rounded-sm text-xs font-medium
                 hover:bg-primary-hover transition-colors">
    Add Transaction
  </button>
</div>
```

### Specs

| Property | Value |
|---|---|
| Container | Centered horizontally and vertically within its parent |
| Vertical padding | `64px` top and bottom (`py-16`) |
| Icon | Lucide icon, 48px, `strokeWidth={1.5}`, `text-text-muted` at 30% opacity |
| Heading | Geist, 14px, semibold (`text-sm font-semibold`), `text-text-muted` |
| Description | Geist, 13px, `text-text-muted`, max-width `280px`, `leading-relaxed` |
| CTA button | Primary button variant (flat `bg-primary`), `20px` top margin |

Two inline variants carry no icon and no `EmptyState`: the Home Budget widget with
no plan for the period shows "No budget plan yet." and a "Set up your budget" text
link (`text-primary hover:text-primary-hover touch-hit`, the catalog's trailing
arrow), and a chart whose every figure is zero shows a centered muted sentence
(`text-sm text-text-muted py-6 text-center`) in place of an axis. The markup is in
components.md §14.

### Per-Page Text

| Page | Lucide Icon | Heading | Description |
|---|---|---|---|
| Transactions | `Receipt` | No transactions yet | Add your first transaction to start tracking your spending. |
| Planned | `CalendarClock` | No planned transactions | Schedule recurring or future transactions here. |
| Categories | `Tag` | No categories | Create categories to organize your transactions. |
| Budgets | `PiggyBank` | No budgets set | Set budgets for your categories to track spending limits. |
| Exchanges | `ArrowLeftRight` | No currency exchanges | Record exchanges between your currencies here. |
| Periods | `CalendarRange` | No budget periods | Create a period to start budgeting. |
| Members | `Users` | Just you for now | Invite team members to collaborate on this workspace. |

### Icon Style Guide

- Size: `48px` (`size={48}`)
- Stroke width: `1.5px` (`strokeWidth={1.5}`)
- Color: `text-text-muted` at 30% opacity (`text-text-muted/30`)
- No SVG illustrations — Lucide icons only, single icon centered above the heading
- No gradients, no complex shading — flat, subdued appearance

---

## 3. Loading & Skeleton States

Replace spinners with **top-edge progress bars** for page-level loads and **wireframe skeletons** for component-level loads.

### Top-Edge Progress Bar

For page-level navigation and data fetching:

```css
@keyframes progress-slide {
  0%   { transform: translateX(-100%); }
  50%  { transform: translateX(0%); }
  100% { transform: translateX(100%); }
}

.progress-bar {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 1px;
  z-index: 700;
  overflow: hidden;
}

.progress-bar::after {
  content: '';
  display: block;
  width: 100%;
  height: 100%;
  background-color: var(--color-primary); /* #171717 */
  animation: progress-slide 1.5s ease-in-out infinite;
}
```

```html
<!-- Top-edge progress bar (1px, full width) -->
<div class="fixed top-0 left-0 w-full h-px z-tooltip overflow-hidden">
  <div class="h-full bg-primary animate-[progress-slide_1.5s_ease-in-out_infinite]"></div>
</div>
```

### Wireframe Skeleton

For component-level loading (cards, tables, forms). Uses 1px borders, not rounded shapes.

```css
@keyframes shimmer {
  0%   { background-position: -200% 0; }
  100% { background-position: 200% 0; }
}

.skeleton {
  background: linear-gradient(
    90deg,
    #FAFAFA 25%,
    #E5E5E5 37%,
    #FAFAFA 63%
  );
  background-size: 200% 100%;
  animation: shimmer 1.5s ease-in-out infinite;
  border: 1px solid var(--color-border);
  border-radius: 0; /* rounded-none — wireframe boxes */
}

/* Dark mode */
.dark .skeleton {
  background: linear-gradient(
    90deg,
    #171717 25%,
    #333333 37%,
    #171717 63%
  );
  background-size: 200% 100%;
}
```

### Skeleton Shapes by Component

```html
<!-- Balance card skeleton -->
<div class="bg-surface border border-border rounded-sm p-4">
  <div class="skeleton h-3 w-10 mb-2 rounded-none"></div>
  <div class="skeleton h-6 w-24 mb-3 rounded-none"></div>
  <div class="grid grid-cols-2 gap-2">
    <div class="skeleton h-3 w-16 rounded-none"></div>
    <div class="skeleton h-3 w-16 rounded-none"></div>
    <div class="skeleton h-3 w-14 rounded-none"></div>
    <div class="skeleton h-3 w-14 rounded-none"></div>
  </div>
</div>

<!-- Table row skeleton (32px row height) -->
<tr class="h-8">
  <td class="px-2 border-b border-border"><div class="skeleton h-3 w-20 rounded-none"></div></td>
  <td class="px-2 border-b border-border"><div class="skeleton h-3 w-32 rounded-none"></div></td>
  <td class="px-2 border-b border-border"><div class="skeleton h-3 w-16 rounded-none"></div></td>
  <td class="px-2 border-b border-border text-right"><div class="skeleton h-3 w-24 ml-auto rounded-none"></div></td>
</tr>

<!-- Modal form skeleton -->
<div class="space-y-4 p-4">
  <div>
    <div class="skeleton h-2.5 w-16 mb-2 rounded-none"></div>
    <div class="skeleton h-8 w-full rounded-none"></div>
  </div>
  <div>
    <div class="skeleton h-2.5 w-20 mb-2 rounded-none"></div>
    <div class="skeleton h-8 w-full rounded-none"></div>
  </div>
  <div class="grid grid-cols-2 gap-4">
    <div>
      <div class="skeleton h-2.5 w-14 mb-2 rounded-none"></div>
      <div class="skeleton h-8 w-full rounded-none"></div>
    </div>
    <div>
      <div class="skeleton h-2.5 w-12 mb-2 rounded-none"></div>
      <div class="skeleton h-8 w-full rounded-none"></div>
    </div>
  </div>
</div>
```

### Rules

| Rule | Detail |
|---|---|
| Delay threshold | Don't show skeletons or progress bar if data loads in < `300ms` |
| Row count | Show 5–8 skeleton rows for table loading |
| Card count | Match the expected number of real cards |
| Shape fidelity | Shapes must approximate real content dimensions |
| No spinners | Never use a centered spinner for page-level or component-level loading |
| Skeleton borders | All skeleton shapes use `border border-border rounded-none` — wireframe boxes, not blobs |
| Inline loading | Use pulse animation on a single element being refreshed |

### Inline Pulse (single-value refresh)

```css
@keyframes pulse {
  0%, 100% { opacity: 1; }
  50%      { opacity: 0.4; }
}
.loading-pulse { animation: pulse 1s ease-in-out infinite; }
```

---

## 4. Toast Notifications

Transient, non-blocking feedback for user actions.

### Layout

```html
<div class="fixed top-5 right-5 z-toast flex flex-col gap-2 pointer-events-none"
     style="max-width: 360px">

  <div class="bg-surface border border-border rounded-sm
              px-4 py-3 flex items-start gap-3
              pointer-events-auto
              animate-[slideInRight_150ms_ease-out]">
    <!-- Lucide icon -->
    <CircleCheck class="text-positive shrink-0" size={20} strokeWidth={1.5} />
    <div class="flex-1 min-w-0">
      <div class="text-[13px] font-semibold text-text">
        Transaction saved
      </div>
      <div class="text-xs text-text-muted mt-0.5">
        <span class="font-mono tabular-nums">150.00 PLN</span> added to Food & Groceries
      </div>
    </div>
    <button class="text-text-muted hover:text-text transition-colors shrink-0 mt-0.5">
      <X size={16} strokeWidth={1.5} />
    </button>
  </div>
</div>
```

### Animations

```css
@keyframes slideInRight {
  from { transform: translateX(calc(100% + 20px)); opacity: 0; }
  to   { transform: translateX(0); opacity: 1; }
}
@keyframes fadeOut {
  from { opacity: 1; }
  to   { opacity: 0; }
}
```

### Variants

| Variant | Lucide Icon | Icon Color | Use |
|---|---|---|---|
| Success | `CircleCheck` | `text-positive` | Successful actions (save, create, delete) |
| Error | `CircleX` | `text-negative` | Failed actions, server errors |
| Info | `Info` | `text-text-muted` | Informational notices |
| Warning | `TriangleAlert` | `text-warning` | Non-critical warnings |

All variants use `bg-surface border border-border rounded-sm`. No shadows.

### Specs

| Property | Value |
|---|---|
| Position | Fixed, `top: 20px`, `right: 20px` |
| Z-index | `toast` (600) |
| Max width | `360px` |
| Padding | `12px 16px` (`px-4 py-3`) |
| Radius | `4px` (`rounded-sm`) |
| Shadow | **None** — `border border-border` only |
| Border | 1px, `--color-border` (`#E5E5E5`) |
| Title font | Geist, 13px, semibold |
| Body font | Geist, 12px, `text-text-muted` |
| Amounts and dates in the body | JetBrains Mono, `font-mono tabular-nums`, the register every amount uses (components.md §13) |
| Default duration | **2000ms** — configurable via `UserPreferences` (1s / 2s / 3s / 5s / persistent) |
| Max visible | **3** — older ones fade out |
| Gap between toasts | `8px` (`gap-2`) |
| Enter animation | `slideInRight` 150ms ease-out |
| Exit animation | `fadeOut` 100ms ease-in |
| Hover | Pause auto-dismiss timer while mouse is over |
| On mobile | Full width, `top: 12px`, `left: 12px`, `right: 12px` |

---

## 5. Dropdown & Menu

Floating panels below a trigger. Used for context selectors, category pickers, action menus.

### Structure

```html
<div class="absolute top-full mt-1 left-0 w-56
            bg-surface border border-border rounded-sm
            py-1 z-dropdown
            animate-[fadeIn_100ms_ease-out]
            overflow-hidden">

  <!-- Search (render when list has > 8 items) -->
  <div class="px-2 pb-1">
    <input class="w-full bg-background border border-border rounded-none px-2 py-1.5
                  text-xs font-mono text-text
                  focus:border-border-focus focus:outline-hidden
                  placeholder:text-text-muted/50"
           placeholder="Search…"/>
  </div>

  <!-- Group label -->
  <div class="font-mono text-[10px] uppercase tracking-wider text-text-muted/60 px-3 py-1.5">
    Workspaces
  </div>

  <!-- Item: selected -->
  <button class="w-full flex items-center gap-2.5 px-3 h-8 text-left
                 text-[13px] text-text font-medium
                 bg-surface-muted transition-colors">
    <Home size={14} strokeWidth={1.5} class="text-text-muted" />
    <span class="flex-1 truncate">Home</span>
    <Check size={14} strokeWidth={1.5} class="text-primary" />
  </button>

  <!-- Item: unselected -->
  <button class="w-full flex items-center gap-2.5 px-3 h-8 text-left
                 text-[13px] text-text
                 hover:bg-surface-hover transition-colors">
    <Building2 size={14} strokeWidth={1.5} class="text-text-muted" />
    <span class="flex-1 truncate">Business</span>
  </button>

  <!-- Divider between groups -->
  <div class="h-px bg-border my-1 mx-2"></div>

  <!-- Destructive action -->
  <button class="w-full flex items-center gap-2.5 px-3 h-8 text-left
                 text-[13px] text-negative-text hover:bg-negative-bg transition-colors">
    <Trash2 size={14} strokeWidth={1.5} />
    <span>Delete workspace</span>
  </button>
</div>
```

```css
@keyframes fadeIn {
  from { opacity: 0; transform: translateY(-4px); }
  to   { opacity: 1; transform: translateY(0); }
}
```

### Specs

| Property | Value |
|---|---|
| Background | `bg-surface` (`#FFFFFF`) |
| Border | `border border-border` (1px, `#E5E5E5`) |
| Radius | `4px` (`rounded-sm`) |
| Shadow | **None** — border only |
| Vertical padding | `4px` (`py-1`) |
| Max height | `280px`, `overflow-y: auto` |
| Min width | Trigger width or `224px` minimum (`w-56`) |
| Item height | `32px` (`h-8`) |
| Item font | Geist, 13px (`text-[13px]`) |
| Item icon | Lucide, 14px, 1.5px stroke, `text-text-muted` |
| Item hover | `bg-surface-hover` (`#F5F5F5`) |
| Selected item | `bg-surface-muted` bg + `Check` icon in `text-primary` |
| Group label | JetBrains Mono, 10px, UPPERCASE, `text-text-muted/60` |
| Group divider | `bg-border`, 1px, `4px` horizontal margin (`mx-2`) |
| Destructive items | `text-negative-text` text, `hover:bg-negative-bg` |
| Search | Shows when the list has > 8 items, or always with `searchable`; on mobile the input sits in the sheet's pinned band under the title (components.md §6, §21) |
| Open animation | `fadeIn` 100ms ease-out |
| Close | Instant — no animation |
| Dismiss | Click outside, `Escape` key, or item selection |
| On mobile | Render as bottom sheet; a modal's title row and action row pin in the sheet's header and footer bands, with the body scrolling between them (components.md §21) |

---

## 6. Z-Index Scale

Never use arbitrary `z-index` values — always reference this scale.

| Token | Value | Use |
|---|---|---|
| `z-dropdown` | `100` | In-page dropdown panels below sticky by original design (date/period pickers, workspace menu) |
| `z-sticky` | `200` | Sticky table headers, floating toolbars |
| `z-popover` | `250` | Transient popovers overlaying sticky in-flow content: listbox panels (Select/MultiSelect/pickers), filter editor panels and menus |
| `z-sidebar` | `300` | Sidebar navigation |
| `z-bottom-nav` | `300` | Bottom navigation (mobile) — never coexists with sidebar |
| `z-topbar` | `400` | Top bar |
| `z-modal-backdrop` | `500` | Modal overlay/backdrop |
| `z-modal` | `510` | Modal panel content |
| `z-toast` | `600` | Toast notifications — visible above modals |
| `z-tooltip` | `700` | Tooltips — always topmost |

The scale is registered as Tailwind v4 `@utility` rules in `frontend/src/index.css`; there are no runtime z-index CSS variables. The table above is the full set; `design/tokens.md` transcribes the registration verbatim.

### The backdrop and the phone bottom nav

A blocking overlay (`Modal`, `BottomSheet`, `CommandPalette`, the receipt image
viewers - everything registered on the `useOverlay` stack) renders its backdrop
at `z-modal-backdrop`: `bg-scrim` (a 20 percent tint) plus `backdrop-blur-sm`.
Below 640px the phone bottom nav sits at `z-bottom-nav`, underneath that
backdrop, and its opaque `bg-surface` band would read through the scrim as a
lighter strip. The ruling: while any blocking overlay is open, the bottom nav
is `visibility: hidden` - invisible, unfocusable and past pointer hit-testing -
and it returns as soon as the last overlay closes. The scrim and blur stay as
they are; the nav yields instead. The nav's own favorites sheet is a DOM child
of the nav, so it restores `visibility: visible` on its wrapper and is not
taken down with the hidden bar.

The guided tour is the standing exception: its shade is `bg-tour-shade`, with no
blur, and it registers on the overlay stack with the page left uncovered
(`coversPage: false` on the shared overlay hook), so the bottom bar stays visible
while a step is open - the tour points at the page, the phone's bottom bar
included. Once a step has found its element, the full-screen shade div drops
`bg-tour-shade` and the shade becomes the highlight frame's own outer shadow
(`0 0 0 200vmax var(--color-tour-shade)`), leaving the framed element clear.

---

## 7. Tooltips

Small floating labels on hover/focus. Used for collapsed sidebar icons, icon-only buttons, truncated text.
For explanatory prose next to a form label - an interactive hint the user clicks or taps to toggle - use the InfoHint component instead (`components.md` §4, Form Inputs).

### Structure

```html
<div class="relative group">
  <button>
    <LayoutDashboard size={14} strokeWidth={1.5} />
  </button>

  <div class="absolute left-full ml-2 top-1/2 -translate-y-1/2
              bg-text text-surface
              font-mono text-[10px] font-medium
              px-2 py-1 rounded-sm whitespace-nowrap
              z-tooltip
              opacity-0 group-hover:opacity-100
              transition-opacity delay-[400ms]
              pointer-events-none">
    Dashboard
    <!-- Arrow pointing left -->
    <div class="absolute right-full top-1/2 -translate-y-1/2
                border-t-[4px] border-b-[4px] border-r-[4px]
                border-t-transparent border-b-transparent border-r-text">
    </div>
  </div>
</div>
```

### Specs

| Property | Value |
|---|---|
| Background | `--color-text` (`#171717`) — inverted |
| Text | `--color-surface` (`#FFFFFF`) — inverted |
| Font | JetBrains Mono, 10px, medium |
| Radius | `4px` (`rounded-sm`) |
| Padding | `4px 8px` (`px-2 py-1`) |
| Arrow | `4px` CSS border triangle, `border-r-text` |
| Show delay | `400ms` |
| Hide delay | `0ms` — instant |
| Max width | `200px` |
| Z-index | `700` (`z-tooltip`) |
| Animation | Opacity, `100ms` |
| Shadow | **None** — border not needed (opaque inverted bg) |
| Placement | Right of trigger (sidebar). Flip if viewport-clipped. |

### When to Use / Not Use

| Use | Don't use |
|---|---|
| Collapsed sidebar icons (tablet) | Elements with visible text labels |
| Icon-only buttons | On mobile (no hover state) |
| Truncated text | For content that needs to be interactive |
| Abbreviations | |

---

## 8. Scrollbar Styling

Custom thin scrollbars for all scrollable containers. Hidden on mobile (touch scrolling only).

```css
/* Apply to all scrollable containers (modal bodies, dropdowns, long lists) */
.scrollbar-thin {
  scrollbar-width: thin;
  scrollbar-color: rgba(229, 229, 229, 0.4) transparent;
}
.scrollbar-thin::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.scrollbar-thin::-webkit-scrollbar-track {
  background: transparent;
}
.scrollbar-thin::-webkit-scrollbar-thumb {
  background: rgba(229, 229, 229, 0.4);
  border-radius: 0; /* rounded-none */
}
.scrollbar-thin::-webkit-scrollbar-thumb:hover {
  background: rgba(229, 229, 229, 0.7);
}

/* Dark mode */
.dark .scrollbar-thin {
  scrollbar-color: rgba(51, 51, 51, 0.5) transparent;
}
.dark .scrollbar-thin::-webkit-scrollbar-thumb {
  background: rgba(51, 51, 51, 0.5);
}
.dark .scrollbar-thin::-webkit-scrollbar-thumb:hover {
  background: rgba(51, 51, 51, 0.7);
}

/* Hide scrollbar entirely — for mobile, horizontal scroll areas */
.scrollbar-none {
  scrollbar-width: none;
}
.scrollbar-none::-webkit-scrollbar {
  display: none;
}
```

| Property | Value |
|---|---|
| Width | `6px` |
| Track | Transparent |
| Thumb | `--color-border` (`#E5E5E5`) at 40% opacity |
| Thumb hover | `--color-border` at 70% opacity |
| Thumb radius | `0px` (`rounded-none`) — sharp edges |
| Apply to | Modal bodies, dropdown lists, sidebar overflow, long tables |
| Mobile | Use `scrollbar-none` — rely on native touch scrolling |

---

## 9. Keyboard Navigation & Focus Management

### Focus Ring

All interactive elements use the Architectural Ledger focus style:

```css
:focus-visible {
  outline: 2px solid var(--color-border-focus); /* #171717 */
  outline-offset: 2px;
  border-radius: inherit;
}
```

### General Rules

| Rule | Detail |
|---|---|
| Tab order | Follows visual left-to-right, top-to-bottom reading order |
| Focus style | `2px solid border-focus` (`#171717`), `2px offset` (defined in `README.md`) |
| Skip link | First focusable element: "Skip to content" link, visually hidden until focused |
| Route change | Move focus to the page `<h1>` on navigation — prevents focus from getting lost |
| No focus trap on page | Only trap focus inside modals and dialogs |

### Modal Focus Trap

When a modal opens:

1. Record which element was focused before the modal opened
2. Move focus to the first focusable element inside the modal (or the close button)
3. Trap `Tab` / `Shift+Tab` within the modal — wrap at boundaries
4. `Escape` closes the modal
5. On close, restore focus to the previously focused element

### Dropdown / Menu Keyboard

| Key | Action |
|---|---|
| `Enter` / `Space` | Open dropdown; select highlighted item |
| `ArrowDown` | Highlight next item |
| `ArrowUp` | Highlight previous item |
| `Home` | Jump to first item |
| `End` | Jump to last item |
| `Escape` | Close dropdown, return focus to trigger |
| Any letter | Type-ahead — jump to item starting with that character |

### Form Keyboard

| Key | Action |
|---|---|
| `Tab` | Next field |
| `Shift+Tab` | Previous field |
| `Enter` | Submit form (when on last field or submit button) |
| `Escape` | Close containing modal (if in a modal) |

### Table Keyboard

| Key | Action |
|---|---|
| `ArrowDown` / `ArrowUp` | Move row highlight |
| `Enter` | Open detail/edit modal for highlighted row |
| `Delete` / `Backspace` | Open delete confirmation for highlighted row |
| `Escape` | Clear row selection |

---

## 10. File Upload & Download

### Upload Zone

For import flows (categories, transactions, etc.).

```html
<!-- Drop zone: idle -->
<div class="border-2 border-dashed border-border rounded-sm p-8
            flex flex-col items-center gap-3 text-center transition-colors
            hover:border-primary/30 hover:bg-surface-hover">
  <Upload size={36} strokeWidth={1.5} class="text-text-muted/40" />
  <div>
    <p class="text-[13px] font-semibold text-text">
      Drop your file here or <button class="text-primary font-semibold underline">browse</button>
    </p>
    <p class="text-xs text-text-muted mt-1">JSON files only, max 5 MB</p>
  </div>
</div>

<!-- Drop zone: active drag -->
<div class="border-2 border-dashed border-primary rounded-sm p-8
            bg-surface-hover flex flex-col items-center gap-3 text-center">
  <Upload size={36} strokeWidth={1.5} class="text-primary/60" />
  <p class="text-[13px] font-semibold text-primary">Drop to upload</p>
</div>

<!-- Upload progress -->
<div class="bg-surface border border-border rounded-sm p-4 flex items-center gap-3">
  <FileText size={20} strokeWidth={1.5} class="text-primary" />
  <div class="flex-1 min-w-0">
    <div class="text-[13px] text-text truncate">transactions-export.json</div>
    <div class="h-1 bg-surface-muted mt-2 overflow-hidden">
      <div class="h-full bg-primary transition-all" style="width: 65%"></div>
    </div>
  </div>
  <button class="text-text-muted hover:text-text transition-colors">
    <X size={16} strokeWidth={1.5} />
  </button>
</div>
```

| Property | Value |
|---|---|
| Border (idle) | `2px dashed`, `--color-border` (`#E5E5E5`) |
| Border (active drag) | `2px dashed`, `--color-primary` (`#171717`) |
| Radius | `4px` (`rounded-sm`) |
| Icon | Lucide `Upload`, 36px, `strokeWidth={1.5}`, `text-text-muted/40` |
| Accepted types | Display in muted helper text (e.g., "JSON files only, max 5 MB") |
| Progress bar track | `bg-surface-muted` (`#E5E5E5`), 1px height (`h-1`), `rounded-none` |
| Progress bar fill | `bg-primary` (`#171717`), `rounded-none` |
| Success | Replace zone with filename + toast success notification |
| Error | Toast error + "Try again" link in the zone |
| Shadow | **None** — borders only |

### Download

Downloads use button triggers + toast feedback:

| Step | Feedback |
|---|---|
| Click "Export" | Info toast: "Preparing export..." |
| File ready | Browser download starts + success toast: "Export complete" |
| Error | Error toast with retry action |

---

## 11. Stepper / Wizard

For multi-step flows (copy budget period, complex imports). Maximum **4 steps** — if more are needed, simplify the flow.

```html
<!-- Step indicator -->
<div class="flex items-center gap-2 mb-6">
  <!-- Completed step -->
  <div class="flex items-center gap-2">
    <div class="h-7 w-7 bg-primary flex items-center justify-center rounded-none">
      <Check size={14} strokeWidth={1.5} class="text-surface" />
    </div>
    <span class="font-mono text-[11px] font-semibold text-primary hidden sm:inline">Source</span>
  </div>

  <div class="flex-1 h-px bg-primary max-w-[48px]"></div>

  <!-- Current step -->
  <div class="flex items-center gap-2">
    <div class="h-7 w-7 border border-border-focus flex items-center justify-center rounded-none">
      <span class="font-mono text-[11px] font-bold text-text">2</span>
    </div>
    <span class="font-mono text-[11px] font-semibold text-text hidden sm:inline">Options</span>
  </div>

  <div class="flex-1 h-px bg-border max-w-[48px]"></div>

  <!-- Future step -->
  <div class="flex items-center gap-2">
    <div class="h-7 w-7 border border-border flex items-center justify-center rounded-none">
      <span class="font-mono text-[11px] font-bold text-text-muted">3</span>
    </div>
    <span class="font-mono text-[11px] text-text-muted hidden sm:inline">Review</span>
  </div>
</div>

<!-- Step content -->
<div class="min-h-[200px]">
  <!-- current step's form / content -->
</div>

<!-- Step navigation -->
<div class="flex justify-between pt-4">
  <button class="bg-surface border border-border text-text px-3 py-1.5 rounded-sm text-xs font-medium
                 hover:bg-surface-hover transition-colors">
    Back
  </button>
  <button class="bg-primary text-white px-3 py-1.5 rounded-sm text-xs font-medium
                 hover:bg-primary-hover transition-colors">
    Continue
  </button>
</div>
```

### Step States

| State | Dot | Connector | Label |
|---|---|---|---|
| Completed | `bg-primary` fill + `Check` icon (white) | `bg-primary` line (`h-px`) | `text-primary` text |
| Current | `border border-border-focus` + number | — | `text-text` text |
| Future | `border border-border` + number | `bg-border` line (`h-px`) | `text-text-muted` text |

| Property | Value |
|---|---|
| Dot size | `28px` square (`h-7 w-7`), `rounded-none` |
| Number font | JetBrains Mono, 11px, bold |
| Label font | JetBrains Mono, 11px, semibold |
| Connector | `1px` height (`h-px`), `max-width: 48px` |
| Labels | Hidden on mobile (`hidden sm:inline`) — dots only |
| Navigation | Back (secondary with border) left, Continue (primary flat) right |
| Last step | "Continue" label changes to "Confirm" or "Finish" |
| Max steps | **4** — rethink the UX if more are needed |
| Radius | `rounded-none` — sharp squares, not circles |
| Shadow | **None** |

---

## 12. Canonical CRUD & Feedback Patterns (U2)

One pattern per action type, implemented uniformly by the redesign screens.
Everything below is enforced through the shared primitives (`Modal`,
`ConfirmDialog`, `Select`, `formStyles`) and TanStack Query.

### Create / Edit

- Triggered from a page header button (`+ New X`) or a per-row action.
- **Create on a page or in a panel, edit in place (transactions) or a `Modal`
  (transfers)**: the form's state machine lives in a hook any host can
  drive (`useTransactionForm` / `useTransferForm`), the fields in presentational
  components (`TransactionFormFields` / `TransferFormFields` + `AmountField`),
  and the host owns the DOM - the `/new` `FormPage` (create below 1024px: URL
  seeds `?type=`/`?account=`/`?copy=`, a sticky two-action footer, an
  unsaved-changes confirm on close), the transactions create panel at 1024px+
  (the `?new=` param, below), or the transfer modal (edit and create at
  1024px+). Transaction editing is no longer a form: the record surface
  (`/transactions/:id` - a full page below 1024px, a side panel beside the
  list at 1024px+) edits one field at a time through `EditableField` rows
  backed by `useTransactionFieldSave` (a full-replace PUT assembled from the
  loaded row). Other entities keep the one-modal pattern: a `Modal` form serving
  both create and edit, keyed on a nullable `entity` prop (`isEdit = !!entity`).
- **The modal panel caps and pins itself** (`Modal`): a default `max-h-[90vh]`
  panel with the body as the scroll child between a pinned header row and an
  optional pinned `footer` slot, so the primary action is visible on open at
  any viewport. Hosts pass padding (and flex layout) through `className`, never
  their own `max-h`/`overflow` class; hosts without an action row pass no
  `footer`. A body form keeps Enter-to-submit by carrying an id that the
  footer's `type="submit"` button associates with through the `form`
  attribute. On mobile the same slots pin in the BottomSheet's header and
  footer bands while the sheet body scrolls between them.
- On submit: validate (see below) → `useMutation`.
- On success: `toast.success('X created' | 'X updated')`, then
  `queryClient.invalidateQueries` for every affected list/report, then close.
- No optimistic updates — invalidate-and-refetch keeps computed balances honest.

```
onSuccess: () => {
  queryClient.invalidateQueries({ queryKey: ['transactions'] })
  queryClient.invalidateQueries({ queryKey: ['current-balances'] })
  toast.success('Transaction added')
  onClose()
}
```

- **An in-flow create panel's open state is a URL param** (`?new=transaction`
  on `/transactions`): shareable, reload-safe, and precedence-ruled - create
  wins the panel slot over a selected record (every create-open write drops
  the selection path; every record-open write strips `new`/`copy`), so the two
  can never co-render and no state reconciliation is needed. Garbage values
  read as unset (`?new=foo` renders the plain list). Below 1024px the same URL
  redirects to `/new` (REPLACE), forwarding `?copy=` so a shared copy link
  survives the band.
- **Master-detail push/replace contract** (the 1024px+ list plus side panel):
  the first open of a record PUSHes (Back returns to the bare list), every
  later selection change REPLACES (Back never walks a click trail), and closing
  the panel REPLACES - an in-page selection write is not a history step. The
  list filters travel in the record URL so the list keeps filtering beside the
  panel. A filter change that proves the open record no longer matches the
  query closes the panel (a conservative client-side mirror of the server
  filter: unevaluable facets close, a loading record holds, a record error
  closes).

### Delete (destructive)

- Never a bare button action. Sets a `deleting` state that opens **`ConfirmDialog`**
  (title, one-line consequence, red confirm).
- On confirm: `useMutation` → `toast.success` + invalidate; on error, surface the
  server message via `toast.error(getApiErrorMessage(...))` (e.g. an account that
  still has records returns 400 — shown, not swallowed).
- Soft-delete (archive) is preferred where the domain protects records; hard
  delete is offered only where it is safe (e.g. archived, record-free accounts).
- Archiving is reversible from its toast: "Account archived" and "Category archived"
  carry an inline **Undo** button (the shared `UndoToast`,
  `components/common/UndoToast.tsx` - the message-plus-button shape of the delete
  Undo window). Undo dismisses the toast and reverses the archive at once; the undo
  path raises no second toast.

### Validation & error display

- Client-side guards run **before** the mutation and report via `toast.error`
  with a specific message (`'Amount is required'`, `'Accounts must differ'`).
- Server/network errors are always surfaced through `toast.error(getApiErrorMessage(error, fallback))` — never silent, never a raw stack.
- Field-level error styling (negative bg + ring + `AlertCircle`) is available on
  `Select` and text inputs per components.md §4 for inline validation.
- The form hosts render field errors inline, **first-blur-then-keystroke**: an
  error stays hidden until its field's first invalid user blur (the `touched`
  latch ignores programmatic mount-time focus steals), then tracks every
  keystroke. A failed submit shows every error at once and focuses the first
  invalid field in visual order, not DOM order. The submit gate is unchanged -
  the inline errors are display-only; the modal keeps the validation toasts
  alongside them, while the `/new` page passes `validationToasts: false` to the
  form hook and shows the inline errors alone (save toasts stay).
- One exception to the toast rules above: a one-field prompt whose only failure is
  the server's answer (the category rename) shows that answer inline - the components.md
  §4 error treatment on the input, the server's `detail` in a `role="alert"` row under
  it, focus back on the input - and raises no toast, which would only repeat the field.

### Empty states

- Dense list/table views use a single muted line: `<p class="text-sm text-text-muted">No X yet.</p>` (or a full-width table row for tables).
- Standalone/first-run pages use the richer `EmptyState` component (§2) with icon,
  title, and a CTA.

### Loading states

- Component-level: skeleton pulses (`animate-pulse` on `bg-surface-muted`
  blocks), never a centered spinner (§3). Lists show a few placeholder rows;
  cards show sized blocks.
- In-flight background refresh (e.g. extraction polling): a small inline
  `Loader2` spinner with a label, scoped to the affected element only.

### Consistency checklist (swept)

| Screen | Create/Edit modal | Delete confirm | toast feedback | skeleton loading | muted empty |
|---|---|---|---|---|---|
| Accounts | ✅ | ✅ (archived only) | ✅ | ✅ | ✅ |
| Transfers | ✅ edit modal; create = `/new` < 1024px | - (history is read-only) | ✅ | ✅ | ✅ |
| Budgets / detail | ✅ | ✅ (archive) | ✅ | ✅ | ✅ |
| Transactions | ✅ edit in place (record page/panel, one-field saves); create = `/new` < 1024px, `?new=` panel + inline add row at 1024px+ | ✅ | ✅ | ✅ | ✅ |
| Planned | ✅ | ✅ | ✅ | ✅ | ✅ |
| Dashboard | — | — | — | ✅ | ✅ |

---

## 13. Adaptive Components (Mobile)

Web and mobile may diverge in *interaction* (dropdown vs. option-list sheet) but never in
*capability* or data rules. The mechanism:

**Callers never branch on device in render.** A shared component decides its
presentation internally:

```tsx
export default function Select<T>(props: SelectProps<T>) {
  const { isMobile } = useBreakpoint()
  if (isMobile) return <SelectSheet {...props} />   // bottom sheet, 44px option rows
  return <SelectDropdown {...props} />               // anchored dropdown panel
}
```

Rules:
1. **One exported API** — same props, same `onChange` contract; zero call-site changes when a
   component gains a mobile variant.
2. **State lives above the variants.** Media queries re-render live, so a resize/rotation
   across the breakpoint swaps presentation mid-interaction — form values and selection must
   survive it.
3. Pick the cheapest level that suffices: CSS breakpoints (layout) → `useBreakpoint()`
   (different interaction pattern) → `useIsTouch()` (input-device behavior: hover reveals,
   hit areas).
4. **Behavior may branch inside a handler; markup never branches.** When the
   *action* differs by tier rather than the presentation, the control stays
   mounted on every tier and its handler branches: the create buttons run
   `isDesktop ? openCreate() : navigate('/new')` (below 1024px creation is the
   `/new` page; at 1024px+ transfers open the modal while transactions set the
   `?new=` panel param - §12). The button's identity and its
   `max-sm:hidden` siblings survive a live resize across the breakpoint, which
   a render-level branch would rebuild.

Adaptive today: `Modal` (→ BottomSheet), `Select`, `DatePicker`, `MainLayout` (sidebar ↔
bottom nav), Members list (table ↔ card list).

### Quick-add flow (mobile)

The bottom-nav FAB navigates to `/new`, the full-page create flow (no action
sheet): one form for a new transaction or transfer, Transfer as a third type
segment beside Expense and Income. A choice that needs an explanation is a list
of radio rows with a hint - transfer mode opens with the "Where does the money
go?" choice (Between my accounts / To someone else / From someone else, each
with a one-line hint; on phones only the chosen option shows its hint). A plain
push, so Back returns to the list the user left; the carry params follow the
scope rules - `type=transfer` from
`/transfers`, and the account filter when it holds exactly one id. The FAB
hides on `/new` itself (the page already is the create form; the slot stays so
the four tabs don't shift) and for viewers/workspace-less users. Planned and
recurring-rule creation is not part of `/new`: the Planned page's own create
buttons are visible on phones. Page-header creation buttons that duplicate the
FAB's action are hidden on phones (`max-sm:hidden`); actions the FAB does *not*
cover (e.g. "New account") stay visible.

---

## 14. Receipt to transaction

A receipt photo becomes a stored receipt first, and a transaction only when the user presses
Save. The flow never holds the user while something slow runs: what the user handed over is
stored at once, the slow read happens in the background, the screens say where the result will
appear, and a way to finish by hand stays open, so nothing is lost when the read fails. Two
routes carry the flow: the list at `/receipts`, and one receipt at `/receipts/:id`, whose view
follows the receipt's state. Every receipts surface is for writers: a viewer is sent to `/` and
no receipts request fires.

| Surface | File |
|---|---|
| One receipt, by state | `pages/ReceiptPage.tsx`, `components/receipts/ReceiptFormHost.tsx` |
| The list, and the three-pane host at 1024 and up | `pages/ReceiptsPage.tsx` |
| Scan button and drop zone | `components/receipts/ScanReceiptButton.tsx`, `components/receipts/DropUploadZone.tsx` |
| Reading view | `components/receipts/ReceiptReading.tsx` |
| List rows, queue column, ready notice | `components/receipts/ReceiptRow.tsx`, `components/receipts/ReceiptQueueColumn.tsx`, `components/receipts/ReceiptReadyNotice.tsx` |
| Activity header button, Home row | `components/layout/ActivityReceiptsButton.tsx`, `components/dashboard/ReceiptsToCheckRow.tsx` |
| Check screen | `components/receipts/ReceiptCheck.tsx`, `components/receipts/CheckField.tsx`, `components/receipts/ReceiptItems.tsx` |
| Hand entry | `components/receipts/ReceiptManual.tsx` |
| Photo | `components/receipts/ReceiptImage.tsx`, `components/receipts/ReceiptImageViewer.tsx` |
| Mapping, money, photo reduction | `utils/receiptMapping.ts`, `utils/format.ts`, `utils/imageResize.ts` |
| Data | `hooks/useReceipts.ts`, `hooks/useDeferredDelete.tsx`, `api/client.ts` |

### States of a receipt

One file is one receipt. The stored receipts are one queue per workspace, visible to every
member who can write, with the uploader's name on each row (a deleted account leaves it empty).
A receipt never leaves the queue by itself: it stays until someone saves or deletes it, and
deleting it is the only way its photo is removed before it is saved.

| Receipt | API states | What the user sees |
|---|---|---|
| Saved, reading | `queued`, `reading` | The reading view: "Photo saved", the steps below, and the note that the user does not have to wait |
| Ready to check | `ready` | The check screen |
| Waiting for the scanner | `waiting` | "Your photo is saved" and the hand-entry form, with the photo in view |
| Could not read | `failed` | The reason in plain words, with "Retake photo" and "Try again" |
| Saved | `saved` | Gone from Receipts: the page replaces to the saved transaction, whose receipt is the photo |

- The view switches when the state changes under the user: the receipt's detail query polls
  while the shared list reports a read in progress, so a page left open moves itself to the
  check screen when the read lands.
- Polling runs every 5 s while any receipt is `queued` or `reading`, and every 30 s while any is
  only `waiting` (the scanner's beat re-queues those, so a ready answer can land at any moment);
  otherwise it stops. The list also refetches when the window regains focus.
- An unknown or foreign id shows a not-found state with a link back to the list.
- A `waiting` receipt is read by itself once the scanner answers again.

### Capture

| Rule | Detail |
|---|---|
| One tap, many receipts | The scan button owns a hidden multiple file input with the server's attachment allowlist (`RECEIPT_FILE_ACCEPT` in `utils/attachments.ts`): images and PDFs. No `capture` attribute, so a phone offers the library beside the camera, and the chooser opens synchronously inside the tap |
| Scanner off | The button stays enabled whenever a parser is configured, whether or not the scanner is answering; when it is off the label says "Scanner offline" (with `CloudOff`) in visible text, never a hover-only title and never a disabled state. The photo is stored first and read when the scanner is back |
| Upload | Real per-file progress; the user may leave while it runs. `useUploadReceipts` sends the files one after another, each reduced first; a failed file is named in one toast and the others continue |
| Landing | After the batch, one stored receipt opens its own page and several open the list |
| Icons | 14 px; while uploading the label is a `Loader2` spinner plus "Uploading…" |
| Photo reduction | Photos are reduced in the browser: a JPEG, PNG or WebP above 2400 px on the long edge is redrawn at 2400 px, its EXIF orientation honored, and sent as JPEG at quality 0.85 on a white background. PDFs and HEIC, images already at or below 2400 px, and any failure send the original file |
| Size cap | None client-side: the server's 15 MB cap and its translated error stand (`MAX_ATTACHMENT_SIZE_MB` in `backend/transactions/attachments.py`) |
| Everywhere | The same button is the New transaction page's header action, and the installed app's shortcut lands on `/new?scan=1`, which points at it until it is used |
| Drop to upload | The whole receipts page accepts images and PDFs through the same uploads, with the same per-file progress. At idle the zone draws nothing: `border-2 border-dashed border-transparent` swaps only its color to `border-primary`, with `bg-surface-hover`, while a drag hovers, so the 2 px never shifts layout. The "Scan receipt" button is the visible equivalent of the gesture |
| Progress rows | The row §10 defines: name in `text-[13px] truncate`, track `h-1 bg-surface-muted`, fill `bg-primary rounded-none` (a failed file's fill turns `bg-negative`). The bar is determinate; many rows are bounded by `max-h-[280px] overflow-y-auto` |
| After a drop | The first stored receipt is selected, through the same guarded selection a queue row uses |

### Reading view

Shown for `queued` and `reading`.

| Rule | Detail |
|---|---|
| Content | "Photo saved", the photo strip, a three-step list ("Saved", "Reading the receipt…", "Ready to check") with an indeterminate bar on the active step, and the note "You can leave. Your photo is saved and will appear in Receipts once it has been read." |
| Bar | `h-1 bg-primary animate-pulse rounded-none` (`components.md` §15), never a spinner |
| Header | `PageHeader` with `backTo` to `/receipts` (`components.md` §2). Its actions slot does not wrap, so the three actions sit in `flex flex-wrap gap-2` |
| The three actions | "Done" to the list, "Scan another" back into capture, "Fill it in by hand now" into hand entry for this receipt |
| Strip | `h-40` tall |
| State flip | Focus moves to the page heading and the change is announced once with `sr-only` `role="status"`; the step list carries no live region of its own |
| Copy | It never promises a notification: the count and the ready notice are how a user is told |

### Receipts list

| Rule | Detail |
|---|---|
| Groups | Three, in this order: "Ready to check ({{count}})", "In progress ({{count}})", "Needs your help ({{count}})". Empty groups are not shown. Group headers are `font-mono text-[10px] font-medium uppercase tracking-wider text-text-muted` with the count in mono |
| Scanner chip | Four states: nothing until the config query has answered; "Scanner not configured" when no parser is set up; "Scanner online"; and "Scanner offline" in the Overdue chip register `bg-warning-bg border-warning/20 text-text` (`components.md` §10) with `CloudOff` at 14 px |
| Retention | A line under the header says "Receipts stay here until someone saves or deletes them.", and the header offers "Scan receipt" |
| Rows | `ReceiptRow`, a link to the receipt's page. Two lines at `min-h-8 pointer-coarse:min-h-[52px]` show what is known so far: the headline (the values-to-check count, "{{count}} values to check", or the state's word), merchant and total once read, the capture time, the "Possible duplicate" chip, and the uploader's name |
| Numbers and text | Total and capture time are `font-mono`, the total right-aligned; dates follow the date-fns locale; the second line wraps (`flex flex-wrap`) with `min-w-0 truncate` on the merchant; a merchant not read is the muted word "Merchant not read", never a dash |
| Selection | The selected row keeps a reserved `border-l-2`, transparent (`border-l-transparent`) until then, and swaps to `border-l-primary bg-surface-hover` with `aria-current` |
| Empty and loading | `EmptyState` with `Receipt` at 48 px; `SkeletonRows` after the 300 ms delay (§3) |
| Activity header | `ActivityTabs` renders `ActivityReceiptsButton` at the row's end, after its tab segments. It is `iconButtonClass` (which carries `shrink-0`) with `ml-auto gap-1.5 px-2` and a 14 px `Receipt` icon; its label `hidden sm:inline text-xs font-medium` shows from 640 px and is `aria-hidden` at every width, the count living in `aria-label` |
| Ready count | It is the Filters trigger's badge: `min-w-[16px] h-4 px-1 rounded-sm bg-primary text-white text-[10px] font-mono inline-flex items-center justify-center`, in flow, and only when the count is above zero |
| Activity routes | `/receipts` is in the Sidebar's `ACTIVITY_ROUTES`, and the Activity tab of the bottom nav lights on it |
| Add button | It carries a dot when receipts are ready: `h-2 w-2 rounded-full bg-negative` at `-top-0.5 -right-0.5` on a `relative` button, plus `ring-2 ring-surface` and `aria-hidden` (`components.md` §18) |
| Home | One row, `ReceiptsToCheckRow`, with the `ChecklistRow` anatomy in a `bg-surface border border-border rounded-sm p-4 mb-4` card above the widget grid ("{{count}} receipts to check") |
| Entry points | The Activity button, the dot and the Home row hide when extraction is not configured, unless receipts already exist; they share `useReceiptEntryPoints` |
| One number | The counts on Home, in the Activity header and on the add button come from one number: `useReceiptEntryPoints().readyCount` is the ready count's single source |
| Ready notice | `ReceiptReadyNotice`, mounted once in `MainLayout`, toasts - "A receipt is ready to check." with a "Check" action - the first time a receipt becomes ready while the app is open, and never for receipts already ready at load. The action rides in the message, the Undo toast's register, on §4's toast spec. There are no push notifications: the count and this notice are how a user is told |
| Below 1024 | A header, the groups and the scan button |

### Three sources, three treatments

Every value shows where it came from. The seed (`mapReceiptToSeed`) reads the parser result
and the workspace's history:

| Source | Treatment |
|---|---|
| Read with confidence | A plain field; a quiet note may name the printed label |
| Read unsurely (below 0.7) or covered by a parser warning | The "Check this" treatment (next section) |
| Suggested from the user's history (a description for a merchant, a category for an item, an account for a currency) | A plain field with the "Suggested from your history" note; the receipt's own merchant name sits beside the description with a one-tap "Use receipt name" whenever the field holds something else |

- The types behind it: a source (`FieldSource`) is `read`, `check` or `suggested`;
  `RECEIPT_LOW_CONFIDENCE` is 0.7; a suggestion applied over a read value still marks the field
  `suggested`, and a suggestion never lifts a check; the type is always expense.
- Each of the nine warning codes of parser contract v1 (`docs/parser-contract.md`) maps through
  `warningsFor` to a translated sentence and the field it belongs to. Unknown codes are dropped;
  raw codes are never shown.
- No per-field source lives in the form hook: the sources are a separate map beside it, and the
  setters the check screen passes to the fields retire the source, so editing a flagged value
  clears it.
- Quiet and suggestion notes are `text-[11px] text-text-muted` (`components.md` §12); no flag
  lives only in a hover title.
- The parser returns no positions, so the photo cannot highlight where a value was read.

### The "Check this" treatment

| Rule | Detail |
|---|---|
| Wrapper | `CheckField` wraps a flagged field (props `flag`, `message`, `onCorrect`, `children`). The element tree is the same flagged or not, so clearing the flag never remounts the field under the user's focus |
| Tint | On the wrapper, never the input: `rounded-sm border border-warning/40 bg-warning-bg p-3`. The input keeps `inputClass`, so the error skin still reads |
| Errors | An error wins over the check: the field's own error row stands between the input and the check sentence |
| Sentence | `text-xs text-warning-text inline-flex items-center gap-1` with `AlertTriangle` at 14 px, linked to the field with `aria-describedby`, never `role="alert"` |
| The action | "It is correct" is a text action with `touch-hit` (the small visual register stays; on a coarse pointer the tap area never drops under 44px) and the Undo action's focus classes; it stays disabled while the field is empty or invalid, and a keyboard press returns focus to the field it described |
| Chip | The "Check this" chip keeps the Planned status chip's base (`inline-flex items-center px-2 py-0.5 border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider select-none`) on `bg-surface border-border text-warning-text` |
| Token | Warning text is `text-warning-text` only, at every size; the `warning` token itself is for icons, borders and fills (`design/tokens.md`) |
| On a saved transaction | The same wrapper and the items list serve a receipt read on a saved transaction: `AttachmentReadResult` inside the record's Receipt `Section`. Label and "Use" on one line, the read value and the stored one on the next with `min-w-0 truncate`; "Use" is a text action with `touch-hit`; the footer is Cancel and "Append to items" (`secondaryButtonClass`) then "Replace items" (`primaryButtonClass`) in `flex flex-wrap justify-end gap-2`; no hover-only confidence flag and no raw codes |

### Summary, duplicates, items and actions

| Rule | Detail |
|---|---|
| Summary | A line at the top counts values read and values to check ("Read", "To check"); both numerals are `font-mono` and the to-check one is `text-warning-text` while it is above zero. Saving is allowed with unchecked values; nothing blocks on them |
| Description | The description row shows what the receipt says ("On the receipt: {{name}}") and offers "Use receipt name" whenever the field holds something else |
| Duplicates | A possible duplicate is a warning banner. `duplicates` is a list: one row per duplicate with its date, description and amount, an "Open it" link to the transaction ending in `ChevronRight` at 14 px, and "Not a duplicate", which dismisses the banner for this page visit |
| Items | One row per read item, the suggested category per item; a low row confidence flags the row. The rows are the shared `SplitRow` rows (`components/transactions/SplitRow.tsx`) in a `divide-y divide-border border-y border-border` list under an `@container`; a flagged row is tinted `bg-warning-bg` and carries the chip and "It is correct" in a footer row under the grid, and any edit to the row clears the flag |
| Row editor | Every row is the shared `SplitRow` inline at every tier: name and amount in the `splitGridClass` grid (`grid-cols-[minmax(0,1fr)_8rem] items-center gap-2`, the category column and the tools joining at `@min-[600px]`, below 320 px the name on a line of its own), the amount right-aligned `tabular-nums` and invalid with `bg-negative-bg border-negative ring-1 ring-negative`, the category as a searchable `Select` listing the transaction's own first as "{{category}} (main)", and the tools on the 44 px coarse floor: a quantity disclosure `button` (`aria-expanded` + `aria-controls`) whose label reads the "quantity×unit price" it holds in `font-mono` and flips `ChevronDown` at 12 px, opening a `role="region"` with Quantity and Unit price in `max-w-xs grid grid-cols-2 gap-2`, beside remove (`iconButtonClass`, `X` at 14 px). Rows can be added and removed |
| Footer | A subtotal per category, right-aligned in 32 px rows, amounts shaped 1,234.56 PLN; then a reconciliation line in exact decimal strings (`reconcileItems`, on `sumAmounts` and `subtractAmounts`): "Items add up to the total" in `text-text-muted`, or "Items are {{amount}} short of the total" / "Items are {{amount}} over the total" in `text-xs text-warning-text` with `AlertTriangle` at 14 px. While they are short, the "Everything else" offer (`bg-background border border-border rounded-sm p-3`) names the line, shows its amount in `font-mono`, says "The difference is saved as its own line." and offers a category Select, and the save sends `remainder_category_id`. A named row without an exact line total shows no money rather than an approximation |
| Category | When the items carry more than one category, the whole-transaction Category field becomes a real button - "{{count}} categories, from the items" - that scrolls to the items card; never a disabled Select |
| Total only | "Save the total only, without items" is a text action with a 44 px coarse target; it sends no items, and "Include the items" brings them back |
| No items | A receipt with no items shows the plain Category field and no items card |
| Save | "Save" confirms the receipt and returns to the list. "Save and check next" shows while another receipt is ready and opens the next ready receipt in list order, or the list when none is left. On a phone the sticky footer holds those two, stacked `max-sm:w-full` with the primary last; from 640 px the row wraps |
| Delete | One action at the end of the body - a non-sticky `flex flex-wrap items-center gap-2 pt-1` row with `destructiveButtonClass` - and none in the rows. It takes effect at once with an Undo toast, never a confirmation (`useReceiptDeferredDelete`, beside the transaction and transfer hooks in `hooks/useDeferredDelete.tsx`): the page navigates to the list at once, the list hides the pending row, the empty state counts the unfiltered list, and Undo brings the row back. Deleting the receipt is the only way its photo is removed before it is saved |
| Consent | Nothing read from a receipt is saved as a transaction without the user pressing Save: both forms save through the receipt (`saveAsReceipt` in `hooks/useTransactionForm.ts`, `receiptsApi.confirm` in `api/client.ts`) |

### Hand entry

| Rule | Detail |
|---|---|
| Waiting | "Your photo is saved" as a quiet note, the photo, and the empty form with the normal defaults; the footer offers "Leave for the scanner" and "Save transaction" |
| Failed | The reason in plain words, one translated sentence ("The scanner could not read this receipt."); the parser's raw error text is never rendered. The notice uses the warning box register, then "Retake photo", "Try again" (which queues another read) and the same form |
| Retake | "Retake photo" uploads a replacement, with the same reduction and progress, and discards the old receipt only after the new one is stored - through the Undo window, so a slip can still be reversed |
| A late read | If the receipt becomes ready while the user is typing, the typed values stay. "The scanner has read this receipt" is announced once with `sr-only` `role="status"` and never takes focus; its two text actions, "Use what it read" and "Keep mine", sit in a wrapping row in the body, not in the sticky footer |
| Shell | The same shell as the check screen (`FormPage`, the strip on top), so nothing jumps when the state flips and typed values and focus survive |

### Three-pane layout at 1024 and up

| Rule | Detail |
|---|---|
| Route | `/receipts/:id` renders `ReceiptsPage` at 1024 and up and `ReceiptPage` below, through one route wrapper, `ReceiptRecordRoute` in `App.tsx`, the way the transaction record route does. `ReceiptsPage` reads `:id` itself; selecting a row changes the route, replaces the entry so Back returns to the list, and asks first while the form holds unsaved edits |
| Panes | Three: the queue column `ReceiptQueueColumn` at a fixed `w-56`, the photo pane `flex-1 min-w-0`, and the form pane at `w-[360px]`. This host has no `max-w-5xl` cap |
| Sticky | The photo pane and the queue are `sticky top-6 self-start`, their height bounded by the viewport and an opaque `bg-surface`, with no z-index utility: `main` is the scrollport |
| Form pane | The page's own column, not a shared panel: the form reports its unsaved edits to the host's guard (`ReceiptPaneGuardContext`), and every way out - a queue row, the form's back action, Escape - goes through one `ConfirmDialog`. It hosts the check screen or hand entry through `ReceiptFormHost` |
| The 1280 crossing | From 1024 to 1279 the queue collapses to a count on a trigger with its rows in a menu; at 1280 and up it is the column. The collapse rides the existing 1280 tier in CSS only: `hidden xl:block` on the column and `xl:hidden` on the trigger, both always mounted, so the form and photo never remount at the crossing |
| Menu | The collapsed queue's menu follows the dropdown specs of §5: `role="menu"`, the trigger's arrow keys, wrapping arrows, Home and End, Escape back to the trigger |
| Keys | Enter in the form saves and opens the next receipt. It is taken on single-line text inputs only: never on a wrapper, the note textarea, the description combobox or a button, and never while an overlay or an open item row holds the key. Up and Down in the queue move focus and selection together, with the mount-time refocus the transactions table has. After save-and-next, focus moves to the form pane heading and the change is announced once (§9) |
| Below 1024 | Nothing changes: the phone flow is the one the earlier sub-sections describe |

### Photo strip, full view and pane

| Rule | Detail |
|---|---|
| Component | `ReceiptImage` takes `receiptId`, a `mode` of `strip` or `pane`, and optional `className` and `readValues` |
| Strip | A fixed height `h-40` showing the top of the photo, with "Enlarge photo". The whole strip is the button and carries `focus-visible:-outline-offset-2`, because its `overflow-hidden` would clip a positive offset |
| Gestures | Pinch and wheel zoom, drag to pan, rotate in quarter turns, double tap toggles fit and full size, all written with pointer events. `touch-none` sits on the gesture surface only |
| Buttons | Every gesture has a visible button: zoom out, zoom in, rotate and fit (Close in the overlay) are real buttons with `iconButtonClass` in an opaque `border-b border-border bg-surface` bar |
| Overlay | Below 1024 the full view is a full-screen overlay through `useOverlay`: the panel is `role="dialog"` with `aria-modal` and `tabIndex={-1}`, layered `z-modal-backdrop` then `z-modal` over `bg-scrim backdrop-blur-sm`, its key handlers on the panel |
| Pane | Pane mode (`mode="pane"`, 1024 and up) is in flow: no scrim, no focus trap, no scroll lock, no overlay and no z tier; its shell is `flex h-full flex-col border border-border bg-surface rounded-sm` |
| Files | A PDF or a type the browser cannot draw (HEIC) shows a file tile with "Open" and the format's name, not an image |
| Naming | The image has an accessible name ("Photo of the receipt"); when read values exist, the text alternative lists them after "The scanner read these values from the photo." |
| Bytes | They come from `useReceiptFile` as a Blob. `ReceiptImage` mints one object URL per blob and revokes it, including when a fetch settles after unmount: a deliberate exception to pinning display URLs in the query cache |
