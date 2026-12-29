// Runs the built CLI end to end, with its own state folder and ports.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const dir = mkdtempSync(path.join(os.tmpdir(), "mdgarden-"));
const env = { ...process.env, MDGARDEN_STATE_DIR: path.join(dir, "state"), MDGARDEN_PORT: "4650" };
const write = (name, content) => {
  mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  writeFileSync(path.join(dir, name), content);
};

function run(args, { input = "", extraEnv = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: dir, env: { ...env, ...extraEnv } });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("close", (code) => resolve({ code, out: out.trim(), err: err.trim(), url: out.split(/\s/)[0] }));
    child.stdin.end(input);
  });
}
const show = (...args) => run([...args, "--no-open"]);
const get = async (url) => (await fetch(url)).text();

let browser;
before(async () => {
  write("work/plan.md", "# Plan\n\n[setup](docs/setup.md#go) [script](run.py) [up](../outside.md) [leak](leak.md)\n\n![p](docs/p.svg)\n");
  write("work/docs/setup.md", "# Setup\n\n## Go\n");
  write("work/docs/p.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>');
  write("work/node_modules/x/README.md", "# no");
  write("outside.md", "# Outside");
  symlinkSync(path.join(dir, "outside.md"), path.join(dir, "work/leak.md"));
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await run(["--stop"]);
  rmSync(dir, { recursive: true, force: true });
});

test("parallel calls share one server, and the same files give the same URL", async () => {
  const results = await Promise.all([1, 2, 3, 4].map(() => show("work/plan.md")));
  assert.deepEqual(results.map((result) => result.code), [0, 0, 0, 0]);
  assert.equal(new Set(results.map((result) => result.url)).size, 1);
  assert.match(results[0].url, /\/plan\.md$/);
});

test("a list keeps the given order; folders skip node_modules", async () => {
  const html = await get((await show("outside.md", "work")).url);
  const names = [...html.matchAll(/<li><a href="\/s\/[^/]+\/([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(names, ["outside.md", "plan.md", "setup.md"]);
});

test("bad input fails with a clear message", async () => {
  assert.match((await show("missing.md")).err, /^Not found: missing\.md$/);
  assert.match((await show("work/docs/p.svg")).err, /^Not a markdown file/);
  assert.equal((await show("missing.md")).code, 1);
  assert.equal((await run(["--nope"])).code, 1);
});

test("stdin", async () => {
  const { url } = await run(["-", "--title", "My notes", "--no-open"], { input: "# Hi there" });
  assert.match(url, /\/my-notes\.md$/);
  assert.match(await get(url), /Hi there/);
});

test("links reach neighbours only", async () => {
  const { url } = await show("work/plan.md");
  const html = await get(url);
  const linked = (name) => new RegExp(`(?:href|src)="(/f/[^"]*${name}[^"]*)"`).exec(html)?.[1].replaceAll("&amp;", "&");
  const setup = linked("setup.md");
  assert.match(await get(new URL(setup, url)), /<h1[^>]*>Setup/);
  assert.equal((await fetch(new URL(linked("p.svg"), url))).headers.get("content-type"), "image/svg+xml");
  assert.equal(html.match(/class="dead-link"/g).length, 3, "script, parent folder and escaping symlink");

  const forged = new URL(setup, url);
  forged.searchParams.set("p", "/etc/passwd");
  assert.equal((await fetch(forged)).status, 403);
});

test("rejects foreign Host headers", async () => {
  const { port, pathname } = new URL((await show("work/plan.md")).url);
  const status = await new Promise((resolve) =>
    request({ port, path: pathname, host: "127.0.0.1", headers: { Host: "evil.example" } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).end()
  );
  assert.equal(status, 403);
});

test("scripts and event handlers in documents are removed", async () => {
  write("evil.md", '# X\n\n<script>alert(1)</script><img src="a.png" onerror="alert(1)"> [j](javascript:alert(1)) <a href="javascript:alert(1)">k</a>\n');
  const article = /<article[\s\S]*<\/article>/.exec(await get((await show("evil.md")).url))[0];
  assert.doesNotMatch(article, /<script|onerror=|href="javascript/);
});

test("the server exits when no tab is open", async () => {
  const extraEnv = { MDGARDEN_STATE_DIR: path.join(dir, "idle"), MDGARDEN_PORT: "4750", MDGARDEN_IDLE_MS: "600" };
  const { url } = await run(["outside.md", "--no-open"], { extraEnv });
  await fetch(url);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await assert.rejects(fetch(url));
  // The same URL works again after the next call.
  assert.equal((await run(["outside.md", "--no-open"], { extraEnv })).url, url);
  assert.equal((await fetch(url)).status, 200);
});

test("live reload keeps the reading position and marks only changed blocks", async () => {
  const lines = Array.from({ length: 80 }, (_, i) => `Paragraph ${i}`);
  const source = () => `# Live\n\n\`\`\`mermaid\ngraph LR\n A-->B\n\`\`\`\n\n${lines.join("\n\n")}\n`;
  write("live.md", source());
  const page = await browser.newPage({ viewport: { width: 1300, height: 700 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto((await show("live.md")).url);
  await page.waitForSelector("pre.mermaid.drawn svg");
  const svgId = await page.locator("pre.mermaid svg").getAttribute("id");

  const paragraph = page.getByText("Paragraph 50", { exact: true });
  await paragraph.evaluate((element) => element.scrollIntoView({ block: "center" }));
  const top = async () => Math.round((await paragraph.boundingBox()).y);
  const initial = await top();

  lines[70] = "Edited";
  lines.splice(3, 0, "New one", "New two");
  // Editors often save by writing a new file over the old one.
  write("live.tmp", source());
  renameSync(path.join(dir, "live.tmp"), path.join(dir, "live.md"));

  await page.waitForSelector(".changed");
  assert.deepEqual(await page.locator(".changed").allTextContents(), ["New one", "New two", "Edited"]);
  assert.ok(Math.abs((await top()) - initial) <= 1, "scroll position moved");
  assert.equal(await page.locator("pre.mermaid svg").getAttribute("id"), svgId, "diagram was redrawn");
  assert.equal(await page.locator("#mdg-changes").textContent(), "3 changes ↓");
  await page.locator("#mdg-changes").click();
  await page.getByText("New one").waitFor();

  // Deleting and restoring the file recovers.
  rmSync(path.join(dir, "live.md"));
  await page.getByText("File not found").waitFor();
  write("live.md", "# Back");
  await page.getByRole("heading", { name: "Back" }).waitFor();
  assert.deepEqual(errors, []);
  await page.close();
});

test("arrow keys move through the list; bad diagrams show their source", async () => {
  write("bad.md", "# Bad\n\n```mermaid\nnot a diagram\n```\n");
  const page = await browser.newPage();
  await page.goto((await show("outside.md", "bad.md")).url);
  await page.keyboard.press("ArrowRight");
  await page.getByRole("heading", { name: "Bad" }).waitFor();
  await page.getByText("Diagram error").waitFor();
  assert.match(await page.locator("pre.mermaid").textContent(), /not a diagram/);
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("heading", { name: "Outside" }).waitFor();
  await page.close();
});

test("package version is reported", async () => {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal((await run(["--version"])).out, version);
});
