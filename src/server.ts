import { createReadStream, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assetType, docUrl, isSigned } from "./links.js";
import { docPage, errorPage } from "./page.js";
import { renderMarkdown } from "./render.js";
import { isMarkdown, loadSession, type Doc, type Session } from "./session.js";
import { buildId, ensureStateDir, serverFile, writeAtomic } from "./state.js";

const HOST = "127.0.0.1";
const FIRST_PORT = Number(process.env.MDGARDEN_PORT ?? 3210);
const IDLE_MS = Number(process.env.MDGARDEN_IDLE_MS ?? 2 * 60 * 60 * 1000);
const MAX_BYTES = 10 * 1024 * 1024;

const staticDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "static");
const STATIC_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2"
};

// Scripts only from our own files: nothing inside a markdown document can run.
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; " +
  "img-src 'self' data: http: https:; media-src 'self' http: https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

let port = 0;
let ticksSinceRequest = 0;

class HttpError extends Error {
  constructor(readonly status: number, readonly title: string, detail: string) {
    super(detail);
  }
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  // Blocks DNS rebinding: a website that points its own domain at 127.0.0.1 has the wrong Host.
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host ?? "")) {
    throw new HttpError(403, "Forbidden", "This server only answers on localhost.");
  }
  if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "Not allowed", "This server is read-only.");
  ticksSinceRequest = 0;

  const url = new URL(request.url ?? "/", `http://${HOST}`);
  if (url.pathname === "/healthz") return send(response, 200, "application/json", JSON.stringify({ pid: process.pid, build: buildId }));

  const [, area, id = "", ...rest] = url.pathname.split("/").map(decodeSegment);
  const name = rest.join("/");

  if (area === "static") return sendStatic(response, [id, ...rest].join("/"));

  const session = area === "s" || area === "f" ? loadSession(id) : null;
  if (!session) throw new HttpError(404, "Nothing here", "Open files with: mdgarden <file.md>");

  if (area === "s" && name === "") {
    response.writeHead(302, { Location: docUrl(session, session.docs[0]!) }).end();
    return;
  }

  let doc: Doc | undefined;
  if (area === "s") {
    doc = session.docs.find((candidate) => candidate.label === name);
  } else {
    const file = url.searchParams.get("p") ?? "";
    if (!isSigned(session, file, url.searchParams.get("k") ?? "")) throw new HttpError(403, "Forbidden", "That link was not made by mdgarden.");
    if (!isMarkdown(file)) return sendAsset(response, file);
    doc = { path: file, label: path.basename(file), base: path.dirname(file) };
  }
  if (!doc) throw new HttpError(404, "Not in this list", name);
  return sendDoc(response, session, doc, url.searchParams.get("since"));
}

/** `since` is the polling request from an open tab: it gets 204 until the file changes. */
async function sendDoc(response: ServerResponse, session: Session, doc: Doc, since: string | null): Promise<void> {
  const stats = await stat(doc.path).catch(() => null);
  if (!stats?.isFile()) throw new HttpError(404, "File not found", doc.path);
  if (stats.size > MAX_BYTES) throw new HttpError(413, "File too large", `${doc.path} is over 10 MB.`);

  const version = `${stats.mtimeMs}-${stats.size}-${stats.ino}`;
  if (since === version) {
    response.writeHead(204).end();
    return;
  }

  const rendered = await renderMarkdown(await readFile(doc.path, "utf8"), session, doc);
  if (since !== null) return send(response, 200, "application/json", JSON.stringify({ version, html: rendered.html }));
  send(response, 200, "text/html; charset=utf-8", docPage(session, doc, rendered, version), { "Content-Security-Policy": PAGE_CSP });
}

async function sendAsset(response: ServerResponse, file: string): Promise<void> {
  const type = assetType(file);
  const stats = await stat(file).catch(() => null);
  if (!type || !stats?.isFile()) throw new HttpError(404, "File not found", file);
  const headers: Record<string, string | number> = { "Content-Type": type, "Content-Length": stats.size, "Cache-Control": "no-cache" };
  if (type === "image/svg+xml") headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
  response.writeHead(200, headers);
  createReadStream(file).on("error", () => response.destroy()).pipe(response);
}

async function sendStatic(response: ServerResponse, name: string): Promise<void> {
  const type = STATIC_TYPES[path.extname(name)];
  if (!type || !/^(fonts\/)?[\w.-]+$/.test(name)) throw new HttpError(404, "Nothing here", name);
  const body = await readFile(path.join(staticDir, name)).catch(() => null);
  if (!body) throw new HttpError(404, "Nothing here", name);
  send(response, 200, type, body);
}

function send(response: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-cache", ...headers }).end(body);
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

async function listen(server: Server): Promise<number> {
  for (let candidate = FIRST_PORT; candidate < FIRST_PORT + 50; candidate += 1) {
    const ok = await new Promise<boolean>((resolve, reject) => {
      const failed = (error: NodeJS.ErrnoException) => (error.code === "EADDRINUSE" ? resolve(false) : reject(error));
      server.once("error", failed);
      server.listen(candidate, HOST, () => {
        server.off("error", failed);
        resolve(true);
      });
    });
    if (ok) return candidate;
  }
  throw new Error(`No free port between ${FIRST_PORT} and ${FIRST_PORT + 49}.`);
}

export async function serve(): Promise<void> {
  ensureStateDir();
  const server = createServer((request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    handle(request, response).catch((error: unknown) => {
      if (!(error instanceof HttpError)) console.error(error);
      if (response.headersSent) return void response.destroy();
      const known = error instanceof HttpError ? error : new HttpError(500, "Something went wrong", String(error));
      send(response, known.status, "text/html; charset=utf-8", errorPage(known.title, known.message), { "Content-Security-Policy": PAGE_CSP });
    });
  });

  port = await listen(server);
  writeAtomic(serverFile, JSON.stringify({ pid: process.pid, port, build: buildId }));

  // Open tabs poll, so silence means no tabs. Counting ticks instead of comparing clocks keeps
  // the server alive when the computer wakes from a long sleep.
  setInterval(() => {
    ticksSinceRequest += 1;
    if (ticksSinceRequest > 60) process.exit(0);
  }, IDLE_MS / 60);
}

export function readServerFile(): { pid: number; port: number; build: string } | null {
  try {
    return JSON.parse(readFileSync(serverFile, "utf8"));
  } catch {
    return null;
  }
}
