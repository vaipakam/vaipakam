## alpha05 — topic headings open the user guide (PR #<n>)

A heading in the app can now carry a guide icon that opens the user guide's
section on that topic inside the existing help panel. The panel shows the
section's summary first, a "Read the guide" button that shows the whole
section, and last a link to the whole guide at that place. The text comes
from the shared guide package in the reader's language, loaded only when the
panel opens, and the panel says so when it falls back to English.

Which heading opens which section, per mode, is one data file. A heading
whose mode has no section shows no icon, and the app's typecheck refuses an
entry whose section is missing or has no summary in any language the guide
ships. The registry starts empty: the guide's summaries are written in the
guide revision (#4516), and each screen's icons are added as its chapter
gets them.

Money facts stay on the page. The guide explains how a feature works; every
figure, consequence and remedy keeps its place as visible text. The section
is rendered as plain elements only: raw HTML is dropped, guide links stay in
the guide, other links only when they are https.

The design rules gain the topic icon (an open book beside the existing info
button), the guide sheet in the help system, and tier C's second home in the
guide.

Advances #4518.
