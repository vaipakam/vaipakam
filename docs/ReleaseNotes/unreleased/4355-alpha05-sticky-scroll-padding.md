## alpha05 — a control scrolled into view no longer lands under the sticky actions

On a phone, a review's Confirm and Cancel stick above the bottom bar, and the header sticks at the top. The page's scroll padding covered only the bottom bar, so a control the browser scrolled into view (by focus, an anchor or a click) could stop underneath the sticky actions or the header, where a tap reached the bar instead of the control. The shell now measures the sticky actions, as it already measured the header, and the page's scroll padding includes both.

This also settles two intermittent phone failures in the end-to-end suite (the deposit's "Remind me later" and the escape withdrawal's Change and Cancel), whose clicks landed on the sticky bar.

Closes #4355
