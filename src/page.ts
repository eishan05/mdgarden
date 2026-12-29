import path from "node:path";

import { docUrl } from "./links.js";
import { escapeHtml, type Rendered } from "./render.js";
import type { Doc, Session } from "./session.js";

const shell = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/static/katex.min.css">
<link rel="stylesheet" href="/static/style.css">
<script src="/static/client.js"></script>
</head>
${body}
</html>
`;

export function docPage(session: Session, doc: Doc, rendered: Rendered, version: string): string {
  const index = session.docs.findIndex((other) => other.path === doc.path);
  const many = session.docs.length > 1;
  const name = rendered.title ?? path.basename(doc.label);

  const item = (other: Doc): string => {
    const directory = path.posix.dirname(other.label);
    return `<li><a href="${docUrl(session, other)}"${other.path === doc.path ? ' aria-current="page"' : ""} title="${escapeHtml(other.path)}">${
      escapeHtml(path.posix.basename(other.label))}${directory === "." ? "" : `<small>${escapeHtml(directory)}</small>`}</a></li>`;
  };
  const step = (other: Doc | undefined, rel: string, text: string): string =>
    other ? `<a rel="${rel}" href="${docUrl(session, other)}"><small>${text}</small>${escapeHtml(other.label)}</a>` : "<span></span>";

  const sidebar = many
    ? `<nav class="files" aria-label="Files"><p>${escapeHtml(session.title ?? `${session.docs.length} files`)}</p><ol>${session.docs.map(item).join("")}</ol></nav>`
    : "";
  // A linked file that isn't in the list has no neighbours.
  const pager = many && index >= 0
    ? `<nav class="pager" aria-label="Previous and next">${step(session.docs[index - 1], "prev", "Previous")}${step(session.docs[index + 1], "next", "Next")}</nav>`
    : "";

  return shell(
    session.title && !many ? session.title : name,
    `<body class="${many ? "many" : "single"}" data-version="${escapeHtml(version)}">
${sidebar}
<main>
<header class="bar"><span class="path" title="${escapeHtml(doc.path)}">${escapeHtml(doc.label)}</span><span id="mdg-status" role="status"></span><button id="mdg-theme" type="button">Theme</button></header>
<article id="mdg-doc">${rendered.html}</article>
${pager}
</main>
<nav class="toc" id="mdg-toc" aria-label="On this page"></nav>
<button id="mdg-changes" type="button" hidden></button>
</body>`
  );
}

export const errorPage = (title: string, detail: string): string =>
  shell(title, `<body class="single"><main><article><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></article></main></body>`);
