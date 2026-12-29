import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const stateDir =
  process.env.MDGARDEN_STATE_DIR ??
  path.join(process.env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state"), "mdgarden");

export const sessionsDir = path.join(stateDir, "sessions");
export const serverFile = path.join(stateDir, "server.json");
export const logFile = path.join(stateDir, "server.log");

const here = path.dirname(fileURLToPath(import.meta.url));

/** Changes with every build, so a rebuilt CLI replaces a server running old code. */
export const buildId = String(Math.trunc(statSync(path.join(here, "server.js")).mtimeMs));

export function ensureStateDir(): void {
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
}

/** Write then rename, so a reader never sees half a file. */
export function writeAtomic(file: string, content: string): void {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, content, { mode: 0o600 });
  renameSync(temporary, file);
}

let cachedSecret: string | undefined;

function secret(): string {
  if (cachedSecret) return cachedSecret;
  const file = path.join(stateDir, "secret");
  try {
    // "wx" makes concurrent first runs agree on one secret.
    writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  cachedSecret = readFileSync(file, "utf8");
  return cachedSecret;
}

export function sign(...parts: string[]): string {
  return createHmac("sha256", secret()).update(JSON.stringify(parts)).digest("base64url").slice(0, 22);
}
