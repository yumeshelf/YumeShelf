---
bump: patch
---
- [ui] Separated tooltip content state from pointer geometry in `TooltipProvider`, switched positioning to imperative `offsetWidth`/`offsetHeight` writes with rounded coordinates, and added `width: max-content` on `.app-tooltip` to eliminate the `useLayoutEffect` `Maximum update depth exceeded` loop.
