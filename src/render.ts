import { randomBytes } from "node:crypto";

import katexPlugin from "@vscode/markdown-it-katex";
import katex from "katex";
import MarkdownIt from "markdown-it";
import anchor from "markdown-it-anchor";
import footnote from "markdown-it-footnote";
import alerts from "markdown-it-github-alerts";
import taskLists from "markdown-it-task-lists";
import sanitizeHtml from "sanitize-html";
import { bundledLanguages, createHighlighter, type BundledLanguage, type Highlighter } from "shiki";

import { resolveLink } from "./links.js";
import type { Doc, Session } from "./session.js";

/**
 * Raw HTML in markdown is allowed but sanitized. Output we generate ourselves (highlighted code,
 * math) needs markup the sanitizer would strip, so it is held back as unguessable text
 * placeholders and put in after sanitizing.
 */
interface Env {
  [key: PropertyKey]: unknown;
  hold(html: string): string;
}
const held = (env: unknown, html: string): string => (env as Env).hold(html);

const MAX_HIGHLIGHT = 100_000;
let highlighter: Highlighter | undefined;

const md = new MarkdownIt({ html: true, linkify: true });
// "plan.md" and "main.rs" are file names here, not domains.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

const interop = <T>(module: T): T => (module as { default?: T }).default ?? module;
const katexOptions = { throwOnError: false, strict: false, trust: false } as const;

md.use(interop(katexPlugin) as never, { katex, ...katexOptions });
md.use(anchor, { slugify: slugify, tabIndex: false });
md.use(footnote);
md.use(taskLists);
md.use(alerts);

for (const rule of ["math_inline", "math_inline_block", "math_block"]) {
  const original = md.renderer.rules[rule]!;
  md.renderer.rules[rule] = (tokens, index, options, env, self) =>
    held(env, original(tokens, index, options, env, self) as string);
}

md.renderer.rules.fence = (tokens, index, _options, env) => {
  const token = tokens[index]!;
  const language = token.info.trim().split(/[\s{,:]/)[0]!.toLowerCase();
  return held(env, codeBlock(token.content, language));
};
md.renderer.rules.code_block = (tokens, index, _options, env) => held(env, codeBlock(tokens[index]!.content, ""));

function codeBlock(code: string, language: string): string {
  if (language === "mermaid") return `<pre class="mermaid">${escapeHtml(code)}</pre>\n`;
  if (language === "math") return `<p class="katex-block">${katex.renderToString(code, { ...katexOptions, displayMode: true })}</p>\n`;

  const source = code.replace(/\n$/, "");
  const known = source.length <= MAX_HIGHLIGHT && highlighter?.getLoadedLanguages().includes(language);
  const pre = known
    ? highlighter!.codeToHtml(source, {
        lang: language,
        themes: { light: "github-light", dark: "github-dark" },
        defaultColor: false
      })
    : `<pre class="shiki"><code>${escapeHtml(source)}</code></pre>`;
  return `<div class="code"${language ? ` data-lang="${escapeHtml(language)}"` : ""}>${pre}</div>\n`;
}

/** Shiki loads each language only when a document first uses it. */
async function loadLanguages(tokens: ReturnType<typeof md.parse>): Promise<void> {
  highlighter ??= await createHighlighter({ themes: ["github-light", "github-dark"], langs: [] });
  const wanted = new Set(
    tokens.filter((token) => token.type === "fence").map((token) => token.info.trim().split(/[\s{,:]/)[0]!.toLowerCase())
  );
  const loaded = new Set(highlighter.getLoadedLanguages());
  const missing = [...wanted].filter((name): name is BundledLanguage => name in bundledLanguages && !loaded.has(name));
  if (missing.length > 0) await highlighter.loadLanguage(...missing);
}

export interface Rendered {
  html: string;
  title: string | null;
}

export async function renderMarkdown(source: string, session: Session, doc: Doc): Promise<Rendered> {
  const { frontMatter, body } = splitFrontMatter(source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));

  const nonce = randomBytes(12).toString("hex");
  const blocks: string[] = [];
  const env: Env = { hold: (html) => `mdg${nonce}x${blocks.push(html) - 1}x` };

  const tokens = md.parse(body, env);
  await loadLanguages(tokens);
  const raw = md.renderer.render(tokens, md.options, env);
  const html = sanitize(raw, session, doc).replace(new RegExp(`mdg${nonce}x(\\d+)x`, "g"), (_, index) => blocks[Number(index)]!);

  const heading = tokens.findIndex((token) => token.type === "heading_open" && token.tag === "h1");
  const title = heading < 0 ? null : plainText(tokens[heading + 1]!.children ?? []);
  return { html: renderFrontMatter(frontMatter) + html, title: title || null };
}

const plainText = (tokens: { type: string; content: string }[]): string =>
  tokens.filter((token) => token.type !== "html_inline").map((token) => token.content).join("").trim();

function sanitize(html: string, session: Session, doc: Doc): string {
  const localSource = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    const resolved = resolveLink(session, doc, value);
    return resolved.kind === "url" ? resolved.url : value;
  };

  return sanitizeHtml(html, {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      "img", "picture", "source", "video", "details", "summary", "input", "del", "ins", "center", "svg", "path"
    ],
    allowedAttributes: {
      "*": ["id", "class", "align", "title", "dir", "lang", "aria-label", "aria-hidden", "role"],
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt", "width", "height", "loading", "referrerpolicy"],
      source: ["src", "srcset", "media", "type"],
      video: ["src", "width", "height", "controls", "muted", "loop"],
      input: ["type", "checked", "disabled"],
      details: ["open"],
      ol: ["start", "reversed", "type"],
      li: ["value"],
      td: ["colspan", "rowspan", "align", "valign", "style"],
      th: ["colspan", "rowspan", "align", "valign", "style"],
      svg: ["viewbox", "width", "height"],
      path: ["d"]
    },
    allowedStyles: { "*": { "text-align": [/^(left|right|center)$/] } },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    transformTags: {
      a: (tagName, { target: _target, rel: _rel, ...attribs }) => {
        if (attribs.href === undefined) return { tagName, attribs };
        const resolved = resolveLink(session, doc, attribs.href);
        if (resolved.kind === "external") {
          return { tagName, attribs: { ...attribs, target: "_blank", rel: "noreferrer" } };
        }
        if (resolved.kind === "url") return { tagName, attribs: { ...attribs, href: resolved.url } };
        const { href, ...rest } = attribs;
        return { tagName, attribs: { ...rest, class: "dead-link", title: `${href} (can't be opened here)` } };
      },
      img: (tagName, attribs) => ({
        tagName,
        attribs: { ...attribs, src: localSource(attribs.src) ?? "", loading: "lazy", referrerpolicy: "no-referrer" }
      }),
      video: (tagName, attribs) => ({ tagName, attribs: { ...attribs, src: localSource(attribs.src) ?? "", controls: "" } }),
      source: (tagName, attribs) => {
        const next = { ...attribs };
        for (const name of ["src", "srcset"]) {
          const value = localSource(next[name]);
          if (value) next[name] = value;
        }
        return { tagName, attribs: next };
      },
      // Checkboxes come from task lists; nothing else should accept input.
      input: (tagName, attribs) => ({
        tagName,
        attribs: { type: "checkbox", disabled: "", ...("checked" in attribs ? { checked: "" } : {}) }
      })
    }
  });
}

function splitFrontMatter(source: string): { frontMatter: string | null; body: string } {
  const match = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(source);
  // Without a "key:" line this is a thematic break, not front matter.
  if (!match || !/^[\w-]+[ \t]*:/m.test(match[1]!)) return { frontMatter: null, body: source };
  return { frontMatter: match[1]!, body: source.slice(match[0].length) };
}

function renderFrontMatter(yaml: string | null): string {
  if (yaml === null) return "";
  return `<details class="front-matter"><summary>Front matter</summary><pre>${escapeHtml(yaml)}</pre></details>\n`;
}

/** Same rules as GitHub, so existing #links work. */
export function slugify(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "").replace(/ /g, "-");
}

export const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
