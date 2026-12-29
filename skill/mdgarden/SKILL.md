---
name: mdgarden
description: Open markdown in the user's browser, nicely rendered. Use when the user asks to show, open, view, preview or read a markdown file (or several, or a folder of them) in the browser, or asks to see a long markdown answer there.
---

Run `mdgarden` with what the user wants to read. It opens a browser tab and returns immediately, so don't run it in the background.

```bash
mdgarden plan.md                              # one file
mdgarden a.md ~/other/b.md --title "Reviews"  # a reading list, in this order
mdgarden docs/                                # every markdown file in a folder
some-command | mdgarden - --title "Report"    # text that isn't in a file
```

- For several files, make one call and put them in the order the user should read them.
- The page reloads itself when a file is saved and marks what changed. After editing a file that is already open, don't run it again.
- Mermaid, math (`$x$`), GitHub alerts, footnotes and task lists all render.
- Tell the user what you opened and give them the printed URL. Use `--no-open` if they only want the URL.
- It works on localhost only, so the link won't open on another device.
