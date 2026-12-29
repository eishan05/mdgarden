# mdgarden

Open markdown files in the browser from one command. It is made for coding agents: ask yours to "show me the plan", and it runs `mdgarden plan.md`.

```bash
mdgarden plan.md                              # one file
mdgarden a.md ~/other/b.md --title "Reviews"  # a reading list, in this order
mdgarden docs/                                # every markdown file in a folder
some-command | mdgarden - --title "Report"    # stdin
```

The command opens a tab, prints the URL and returns. One background server handles every call and exits after two hours with no open tabs.

- **Live reload.** When a file is saved the page updates in place, keeps your position and marks the blocks that changed.
- **Rendering.** GitHub-flavoured markdown, Mermaid, KaTeX math, alerts, footnotes, front matter and highlighted code. No CDN, so it works offline.
- **Keys.** `←` `→` previous and next file, `c` next change, `t` theme.

## Install

Requires Node.js 20+.

```bash
git clone https://github.com/eishan05/mdgarden.git
cd mdgarden
npm install   # also builds
npm link
```

To teach Claude Code when to use it, link the skill:

```bash
ln -s "$PWD/skill/mdgarden" ~/.claude/skills/mdgarden
```

The `mdgarden` package on npm is a different project.

## Options

| Option | |
|---|---|
| `--title <text>` | Name for the list, or for stdin |
| `--no-open` | Print the URL without opening a browser |
| `--stop` | Stop the background server |

`MDGARDEN_PORT` changes the first port to try (default `3210`). State lives in `~/.local/state/mdgarden`, including the text of recent stdin documents.

## What it can read

The server listens on `127.0.0.1` only and never writes to your files. It serves the files you listed, plus images and markdown files they link to inside the same git repository (or the same folder, outside a repository). Scripts inside documents are removed. Images hosted on the web are loaded from the web.

## Development

`npm test` builds and runs the end-to-end tests. They need a browser once: `npx playwright install chromium --only-shell`.

The first version is described in [this write-up](https://www.eishanlawrence.com/blog/mdgarden).
