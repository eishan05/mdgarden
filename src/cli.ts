#!/usr/bin/env node
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import open from "open";

import { docUrl } from "./links.js";
import { readServerFile, serve } from "./server.js";
import { createSession, saveSession, UserError } from "./session.js";
import { buildId, ensureStateDir, logFile, stateDir } from "./state.js";

const USAGE = `Usage: mdgarden <file.md | folder | ->... [--title <text>] [--no-open]

Opens markdown files in the browser and returns immediately.
Several files become one reading list, in the order given. "-" reads stdin.

  --title <text>  name for the list, or for stdin
  --no-open       print the URL without opening a browser
  --stop          stop the background server
  --version, --help`;

async function main(): Promise<void> {
  const { values, positionals } = parse();
  if (values.help) return console.log(USAGE);
  if (values.version) return console.log(packageVersion());

  ensureStateDir();
  if (values.stop) {
    console.log((await stopServer()) ? "Stopped." : "Not running.");
    return;
  }

  // v1 was "mdgarden show <folder>".
  if (positionals[0] === "show" && !existsSync("show")) {
    positionals.shift();
    if (positionals.length === 0) positionals.push(".");
  }
  if (positionals.length === 0) throw new UserError(USAGE);

  const stdin = positionals.includes("-") ? await text(process.stdin) : null;
  if (stdin !== null && !stdin.trim()) throw new UserError("Nothing on stdin.");
  const session = createSession(positionals, values.title ?? null, process.cwd(), stdin);
  saveSession(session, stdin);

  const url = `http://127.0.0.1:${await ensureServer()}${docUrl(session, session.docs[0]!)}`;
  console.log(session.docs.length > 1 ? `${url} (${session.docs.length} files)` : url);

  if (values["no-open"]) return;
  try {
    await openBrowser(url);
  } catch (error) {
    throw new UserError(`Could not open a browser (${(error as Error).message}). Open the URL above yourself.`);
  }
}

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        title: { type: "string" },
        "no-open": { type: "boolean" },
        stop: { type: "boolean" },
        version: { type: "boolean" },
        help: { type: "boolean", short: "h" }
      }
    });
  } catch (error) {
    throw new UserError(`${(error as Error).message}\n\n${USAGE}`);
  }
}

async function openBrowser(url: string): Promise<void> {
  const child = await open(url);
  // A missing opener is reported as an event, or as a quick non-zero exit.
  // open() unrefs the child, so the timer is also what keeps this process alive meanwhile.
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 1500);
    const finish = (error?: Error): void => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    child.once("error", finish);
    child.once("exit", (code) => finish(code ? new Error(`exit code ${code}`) : undefined));
  });
}

async function health(): Promise<{ pid: number; port: number; build: string } | null> {
  const known = readServerFile();
  if (!known) return null;
  try {
    const response = await fetch(`http://127.0.0.1:${known.port}/healthz`, { signal: AbortSignal.timeout(2000) });
    const body = (await response.json()) as { pid: number; build: string };
    // Another program may have taken the port since.
    return body.pid === known.pid ? { ...body, port: known.port } : null;
  } catch {
    return null;
  }
}

async function stopServer(): Promise<boolean> {
  const running = await health();
  if (!running) return false;
  process.kill(running.pid);
  for (let i = 0; i < 40 && (await health()); i += 1) await sleep(50);
  return true;
}

async function ensureServer(): Promise<number> {
  const running = await health();
  if (running?.build === buildId) return running.port;

  // Two agents may call at the same moment; only one may start the server.
  const lock = path.join(stateDir, "start.lock");
  if (!takeLock(lock)) {
    const other = await waitForServer();
    if (other) return other;
    throw new UserError(`The server did not start. See ${logFile}`);
  }

  try {
    const again = await health();
    if (again?.build === buildId) return again.port;
    if (again) await stopServer();

    const log = openSync(logFile, "w", 0o600);
    spawn(process.execPath, [fileURLToPath(import.meta.url)], {
      cwd: "/",
      detached: true,
      env: { ...process.env, MDGARDEN_SERVE: "1" },
      stdio: ["ignore", log, log]
    }).unref();
    closeSync(log);

    const port = await waitForServer();
    if (!port) throw new UserError(`The server did not start. See ${logFile}`);
    return port;
  } finally {
    rmSync(lock, { force: true });
  }
}

async function waitForServer(): Promise<number | null> {
  for (let i = 0; i < 100; i += 1) {
    const running = await health();
    if (running?.build === buildId) return running.port;
    await sleep(100);
  }
  return null;
}

function takeLock(file: string): boolean {
  const age = Date.now() - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
  if (age > 15_000) rmSync(file, { force: true });
  try {
    closeSync(openSync(file, "wx"));
    return true;
  } catch {
    return false;
  }
}

const packageVersion = (): string =>
  JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")).version;

if (process.env.MDGARDEN_SERVE) {
  await serve();
} else {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof UserError ? error.message : error);
    process.exitCode = 1;
  }
}
