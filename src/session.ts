import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";

import { sessionsDir, sign, writeAtomic } from "./state.js";

export interface Doc {
  /** Absolute path of the file on disk. */
  path: string;
  /** Shortest path that is unique in the session; used in the URL and sidebar. */
  label: string;
  /** Folder that relative links resolve against. */
  base: string;
}

export interface Session {
  id: string;
  title: string | null;
  docs: Doc[];
}

const MAX_DOCS = 500;
const KEEP_SESSIONS = 100;
const IGNORED = new Set(["node_modules", "dist", "build", "vendor", "__pycache__"]);
const MARKDOWN = /\.(md|markdown|mdown|mdx)$/i;

export const isMarkdown = (file: string): boolean => MARKDOWN.test(file);

export class UserError extends Error {}

export function createSession(args: string[], title: string | null, cwd: string, stdin: string | null): Session {
  const targets = args.map((arg) => (arg === "-" ? "-" : path.resolve(cwd, arg)));
  // The same request gets the same URL, so asking twice does not litter the browser history.
  const stdinKey = stdin === null || title ? "" : createHash("sha256").update(stdin).digest("hex");
  const id = sign("session", cwd, title ?? "", stdinKey, ...targets).slice(0, 12);

  const files = new Map<string, string>();
  for (const [index, target] of targets.entries()) {
    if (target === "-") {
      const name = `${slug(title ?? "stdin")}.md`;
      const file = path.join(sessionsDir, `${id}.stdin`, name);
      files.set(file, cwd);
      continue;
    }
    for (const file of expand(target, args[index]!)) files.set(file, path.dirname(file));
  }

  if (files.size > MAX_DOCS) {
    throw new UserError(`That is ${files.size} markdown files (limit ${MAX_DOCS}). Pick a smaller folder or list the files.`);
  }

  const paths = [...files.keys()];
  const labels = shortLabels(paths);
  return { id, title, docs: paths.map((file, i) => ({ path: file, label: labels[i]!, base: files.get(file)! })) };
}

function expand(target: string, original: string): string[] {
  const stats = statSync(target, { throwIfNoEntry: false });
  if (!stats) throw new UserError(`Not found: ${original}`);
  if (stats.isDirectory()) {
    const found = walk(target);
    if (found.length === 0) throw new UserError(`No markdown files in ${original}`);
    return found;
  }
  if (!stats.isFile() || !(isMarkdown(target) || /\.txt$/i.test(target) || path.extname(target) === "")) {
    throw new UserError(`Not a markdown file: ${original}`);
  }
  return [target];
}

function walk(directory: string, found: string[] = []): string[] {
  const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => {
    const rank = (name: string) => (/^(readme|index)\./i.test(name) ? 0 : 1);
    return rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, undefined, { numeric: true });
  });
  for (const entry of entries) {
    if (entry.isFile() && isMarkdown(entry.name)) found.push(path.join(directory, entry.name));
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || IGNORED.has(entry.name)) continue;
    try {
      walk(path.join(directory, entry.name), found);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
    }
    if (found.length > MAX_DOCS) {
      throw new UserError(`More than ${MAX_DOCS} markdown files. Pick a smaller folder or list the files.`);
    }
  }
  return found;
}

/** ["/a/x.md", "/a/one/README.md", "/a/two/README.md"] -> ["x.md", "one/README.md", "two/README.md"] */
export function shortLabels(paths: string[]): string[] {
  const parts = paths.map((file) => file.split(path.sep).filter(Boolean));
  const suffix = (i: number, length: number) => parts[i]!.slice(-length).join("/");
  return parts.map((own, i) => {
    for (let length = 1; length < own.length; length += 1) {
      const candidate = suffix(i, length);
      if (parts.every((_, j) => j === i || suffix(j, length) !== candidate)) return candidate;
    }
    return own.join("/");
  });
}

export function saveSession(session: Session, stdin: string | null): void {
  if (stdin !== null) {
    const doc = session.docs.find((candidate) => candidate.path.startsWith(path.join(sessionsDir, `${session.id}.stdin`)));
    if (doc) {
      mkdirPrivate(path.dirname(doc.path));
      writeAtomic(doc.path, stdin);
    }
  }
  writeAtomic(path.join(sessionsDir, `${session.id}.json`), JSON.stringify(session));
  prune();
}

export function loadSession(id: string): Session | null {
  if (!/^[\w-]{12}$/.test(id)) return null;
  const file = path.join(sessionsDir, `${id}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Session) : null;
}

function prune(): void {
  const saved = readdirSync(sessionsDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({ id: name.slice(0, -5), time: statSync(path.join(sessionsDir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.time - a.time);
  for (const { id } of saved.slice(KEEP_SESSIONS)) {
    rmSync(path.join(sessionsDir, `${id}.json`), { force: true });
    rmSync(path.join(sessionsDir, `${id}.stdin`), { recursive: true, force: true });
  }
}

const slug = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "stdin";

const mkdirPrivate = (directory: string): void => void mkdirSync(directory, { recursive: true, mode: 0o700 });
