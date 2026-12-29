// Compiles the CLI/server and the browser script, and copies the browser assets
// (Mermaid, KaTeX) into dist/static so everything works offline.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const at = (...parts) => path.join(root, ...parts);

rmSync(at("dist"), { recursive: true, force: true });
mkdirSync(at("dist/static/fonts"), { recursive: true });

for (const project of ["tsconfig.json", "client/tsconfig.json"]) {
  execFileSync("npx", ["tsc", "-p", project], { cwd: root, stdio: "inherit" });
}

cpSync(at("client/style.css"), at("dist/static/style.css"));
cpSync(at("node_modules/mermaid/dist/mermaid.min.js"), at("dist/static/mermaid.min.js"));
cpSync(at("node_modules/katex/dist/katex.min.css"), at("dist/static/katex.min.css"));
for (const font of readdirSync(at("node_modules/katex/dist/fonts"))) {
  if (font.endsWith(".woff2")) cpSync(at("node_modules/katex/dist/fonts", font), at("dist/static/fonts", font));
}
chmodSync(at("dist/cli.js"), 0o755);
