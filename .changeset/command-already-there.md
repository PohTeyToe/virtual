---
'@tanstack/virtual-core': patch
---

Settle a scroll command whose element is already at the target. On a short `anchorTo: 'end'` list, a row that grew could leave `scrollOffset` past an element that never left 0. `scrollToIndex(0)` then moved nothing, no scroll event came, and `onSettled` waited up to 5 seconds.
