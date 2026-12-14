# BlinkFarms design system (round 3)

Round 2 was rejected by the owner (beige, capsules, boxes-in-boxes, clutter).
Round 3 rules: white canvas `#FFFFFF`, surface `#F4F7F4`, ink `#14201A`,
one deep-green primary `#14532D`, one amber accent `#B45309` (focus/active
nav only), hairlines `#E3E8E4`, secondary text `#54655B`, semantic state
colors only (`#166534`/`#92400E`/`#B91C1C`). No gradients, no beige.
One font everywhere: Cairo 400/600/800, tabular numbers. Logo: the original
`/logo.png`. One card level per screen; everything else is lists, hairline
dividers and whitespace. No capsules/badges except one real state. Short
copy: title + one line + content. Mobile header: logo + name + one button,
bottom nav; desktop sidebar.

# BlinkFarms design system

One system for every surface. Identity: a field instrument — neutral canvas,
white surfaces, one deep-green primary, semantic color only for state.
No gradients, glass, ruled-paper texture, stamp shadows, or emoji icons.
(Replaces the rejected "field ledger" theme.)

## Tokens (source: `blinkui/src/app/globals.css` + `blinkui/tailwind.config.ts`)

| Token | Value | Use |
|---|---|---|
| `bg` | `#F5F6F3` | page canvas |
| `surface` / `surface-2` / `surface-3` | `#FFFFFF` / `#EEF1EA` / `#E3E8DE` | cards, panels, wells |
| `text` / `text-2` / `text-3` | `#1A241C` / `#435144` / `#5A6B5C` | primary / secondary / caption text |
| `border` / `border-strong` | `#D8DED3` / `#B9C4B4` | hairlines, input borders |
| `primary` (+hover/active/soft) | `#1F5C36` / `#184A2B` / `#123A21` / `#E2EFE3` | main action, current nav |
| `info` (+soft) | `#0F5E63` / `#E0EFEF` | provenance, focus ring |
| `warning` (+fill/soft) | `#7A4E00` / `#D9A441` / `#FBF0D3` | sample/degraded/stale |
| `danger` (+hover/soft) | `#B3261E` / `#8F1D17` / `#FBE9E7` | error, destructive |
| `success` (+soft) | `#1F6B3A` / `#E2EFE3` | confirmed/ready |

Contrast (WCAG, computed): text/bg 14.7:1, text-2/white 8.4:1,
text-3/white 5.7:1, text-3/surface-2 5.0:1, white/primary 8.0:1,
primary/primary-soft 6.7:1, info/white 7.5:1, warning/warning-soft 6.3:1,
danger/danger-soft 5.6:1. All small-text pairs ≥ 4.5:1 (AA).

- **Type:** IBM Plex Sans Arabic 400/500/600/700, fallback Tajawal → Cairo →
  system. Scale 12/14/16/20/24/32 with Arabic line-height (body 16/26).
  Hierarchy by size + weight; no 800/900. Numbers always tabular (`bf-num`,
  `td/th`).
- **Spacing:** 4pt scale, layout rhythm on 8pt steps.
- **Radius:** 6 / 10 / 14 / 18 / full. **Shadow:** sm/md/lg soft elevations only.
- **Touch:** every interactive target ≥ 44×44px (`min-h-touch`, `.bf-btn`,
  `.bf-icon-btn`, nav items). Inputs are 16px to stop iOS focus zoom.

## Components

CSS primitives in `globals.css`, React wrappers in `src/components/ui.tsx`:
`Button` (primary/secondary/ghost/danger + loading + disabled), `IconButton`,
`Badge`, `Alert` (info/warning/danger/success), `EmptyState`, `Skeleton`,
`Field` (label/hint/error), `SourceLine` (source + observed/retrieved time —
renders only what it is given), `PageHeader`. Plus `.bf-card`, `.bf-panel`,
`.bf-input/.bf-select/.bf-textarea` (hover/focus/disabled/`aria-invalid`),
`.bf-segmented`, `.bf-nav-item`, `.bf-bottom-nav-item`.

States are mandatory: hover, `:focus-visible` (3px info outline, never
removed), disabled, loading (spinner/skeleton + `aria-busy`), empty (honest
copy, no invented figures), error (`role="alert"`). `prefers-reduced-motion`
is respected globally.

## Layout

Mobile-first. Dashboard: bottom nav (<lg: field / rotation / assistant),
248px sidebar on desktop (≥lg) with brand, nav, profile, language; field
picker stays in the top bar. Safe-area padding on bottom bars. RTL-first with
logical properties (`ms/me/ps/pe/start/end`, `border-e`).

## Data honesty in UI

Figures render only with provenance (source + observation/retrieval time via
`ProvenanceBadge`/`SourceLine`) or an explicit unavailable/degraded/error
state. Sample fields are badged as samples. Nothing in the design layer
invents a number, a date, or a "live" claim.

## Legacy mapping

Old names (`ink/paper/leaf/canal/wheat/clay/forest/cream`, `.bf-ledger-bg`,
`.organic-card`, `shadow-stamp`) are remapped onto the tokens so untouched
components inherit the system. Do not add new usages; migrate to semantic
names when touching a file.
