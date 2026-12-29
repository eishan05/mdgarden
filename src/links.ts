import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import { isMarkdown, type Doc, type Session } from "./session.js";
import { sign } from "./state.js";

const ASSET_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf"
};

export const assetType = (file: string): string | undefined => ASSET_TYPES[path.extname(file).toLowerCase()];

export const docUrl = (session: Session, doc: Doc): string => `/s/${session.id}/${encodePath(doc.label)}`;

const encodePath = (value: string): string => value.split("/").map(encodeURIComponent).join("/");

/**
 * URL for a file that was not listed but is linked from a rendered document. The signature
 * means only links we rendered ourselves work: nobody can ask for an arbitrary path.
 */
function linkedUrl(session: Session, file: string): string {
  const query = new URLSearchParams({ p: file, k: sign("file", session.id, file) });
  return `/f/${session.id}/${encodeURIComponent(path.basename(file))}?${query}`;
}

export const isSigned = (session: Session, file: string, signature: string): boolean =>
  signature === sign("file", session.id, file);

/** The folder a document's links may reach: its git repository, or else its own folder. */
function rootOf(base: string): string {
  for (let directory = base; ; directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, ".git"))) return directory;
    if (path.dirname(directory) === directory) return base;
  }
}

const isInside = (root: string, file: string): boolean => {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

export type Resolved = { kind: "url"; url: string } | { kind: "external" } | { kind: "unavailable" };

export function resolveLink(session: Session, doc: Doc, href: string): Resolved {
  if (/^([a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return { kind: "external" };
  if (href === "" || href.startsWith("#")) return { kind: "url", url: href };

  const [, rawPath = "", hash = ""] = /^([^?#]*)(?:\?[^#]*)?(#.*)?$/s.exec(href) ?? [];
  let target: string;
  try {
    target = decodeURIComponent(rawPath);
  } catch {
    target = rawPath;
  }

  const root = rootOf(doc.base);
  const candidates = target.startsWith("/")
    ? [path.join(root, target), path.normalize(target)]
    : [path.resolve(doc.base, target)];

  for (const candidate of candidates) {
    const listed = session.docs.find((other) => other.path === candidate);
    if (listed) return { kind: "url", url: docUrl(session, listed) + hash };
    if (!isMarkdown(candidate) && !assetType(candidate)) continue;
    if (!statSync(candidate, { throwIfNoEntry: false })?.isFile()) continue;
    // Compare real paths so a symlink cannot lead out of the root.
    const real = realpathSync(candidate);
    if (!isInside(realpathSync(root), real) || (!isMarkdown(real) && !assetType(real))) continue;
    return { kind: "url", url: linkedUrl(session, real) + hash };
  }
  return { kind: "unavailable" };
}
