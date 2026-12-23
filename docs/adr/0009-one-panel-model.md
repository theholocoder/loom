# One Panel model for the Side area and the Dock

The sidebar (one width for Session info and Changes, saved app-wide) and the Dock (each Session's own open state and height, lost when Loom quits) were two systems. Both become **Panel areas** holding **Panels** of the same model. Each Panel kind registers once: its default area and minimum and preferred size where main can read them, and its label, icon, badge and content in the renderer's Panel registry. A Panel keeps its own state and is asked to show something through the Session it belongs to, so a new kind needs nothing of the Session view. We split the saved state by who it belongs to:

- **The Layout is app-wide and kept across restarts.** That means which area each Panel kind sits in, and each kind's width (in the Side area) or height (in the Dock). The Side area takes the size of the Panel it shows, so Changes can stay at 640px while the Merge request stays at 400px. Every Terminal shares one size.
- **The rest belongs to each Session and is kept in the database.** That means which Panels are open in each area, which one is shown, and whether each area is shown. Terminals still end when Loom quits, so their tabs don't come back. A new Session opens with the default Panels: Changes, in a Side area left hidden until the user asks for it.

We rejected one app-wide set of open Panels because Terminals belong to one Session and a Merge request Panel means nothing on a Session without one. We rejected one size per area because Changes and the Merge request want opposite widths: sharing one width is what broke the old sidebar.

## Layout decisions that come with it

- **The composer spans only the conversation column.** The Side area runs full height, from the Glance strip to the bottom, beside it. The Dock spans the whole Session under both.
- **Review mode hides the Side area** while it's on. The reviewed Panel is the Side area's content, so keeping both would mean three columns. Leaving review mode (Esc or ⤢) brings the Side area back as it was.
- **Below 1100px a Panel in the Side area folds the sidebar to its 48px rail** (#572), and the sidebar comes back when the Side area closes. Below 860px the sidebar is always a rail. A width or a fold the user chose wins, and an automatic fold is never saved.
- **The Side area becomes an overlay drawer** over the conversation, with a scrim, only when the sidebar as it would then be, the conversation's 360px and a Panel's 320px can't fit. It closes when you click outside, press Esc or open another Session. The Dock doesn't change.
- **Tab overflow:** the active tab always keeps its label. When tabs don't fit, the inactive ones drop to icon and badge (with a tooltip) first. Those that still don't fit go into a ⌄ menu, last tab first.

`docs/prototypes/side-panels.html` shows all of this.

## Split areas (#193)

Either area can be split into two **Panel stacks**: the Side area's one above the other, the Dock's side by side. Which stack each kind sits in is part of the Layout, like its area, so a split holds in every Session: an area shows as split only while both its stacks have Panels open. A tab moves between areas and stacks from its menu, or by dragging it. As every Panel of a kind sits in one place, an area splits only with Panels of two kinds in it: a Dock of Terminals alone can't be split.

We kept one size per kind rather than adding a split ratio. A split area takes the larger of its two shown Panels' sizes across it, and dragging its edge sizes both. Its second stack takes the size of the Panel it shows along the area (its height in the Side area, its width in the Dock), which each kind already has from sitting in the other area.

## Main applies the Layout (#230)

A Session's stored Panels also record where each one sits, by which area and stack it is in, so they can disagree with the Layout: a Session not opened since a kind was moved still has it where it was. Main is the one place that reconciles the two. It serves each Session's Panels with every Panel in the place the Layout has for its kind, without those of Terminals that ended. It serves them again to those watching when the Layout changes or a Terminal ends. It also keeps Panels the renderer sends in that same shape. The renderer shows what main serves. It sends Panels back only for the user's own changes, placing them in the Layout itself so they show at once, until main has kept them.

We kept placement in the stored format rather than dropping it. Dropping it would need a migration, and once main is the one reconciler a stale placement does no harm: main moves it when it serves it.
