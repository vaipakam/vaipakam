## Thread — The website's pages load their styles from the website (PR #5228)

Each page of the website is drawn once while the site is built, so a visitor sees it before any script runs. Since an update of the build tool, those pages asked for some of their scripts and one style sheet at the build machine's own address. A visitor's browser could not load them there, so part of the styling was missing until the page's scripts had run. The pages now ask the website itself, and a build that still names the build machine is refused.
