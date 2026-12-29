// Runs in <head> so the saved theme applies before first paint; the rest waits for the DOM.
declare const mermaid: {
  initialize(config: object): void;
  render(id: string, source: string): Promise<{ svg: string }>;
};

type Theme = "light" | "dark";
const root = document.documentElement;
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const savedTheme = (): Theme | null => localStorage.getItem("mdgarden:theme") as Theme | null;
const applyTheme = (): void => {
  root.dataset.theme = savedTheme() ?? (systemDark.matches ? "dark" : "light");
};
applyTheme();

document.addEventListener("DOMContentLoaded", () => {
  const article = document.getElementById("mdg-doc");
  if (!article) return;

  const status = document.getElementById("mdg-status")!;
  const toc = document.getElementById("mdg-toc")!;
  const changesButton = document.getElementById("mdg-changes")!;

  // ---- Theme ----

  const themeChanged = (): void => {
    applyTheme();
    void drawDiagrams(article.querySelectorAll<HTMLElement>("pre.mermaid"), true);
  };
  const toggleTheme = (): void => {
    localStorage.setItem("mdgarden:theme", root.dataset.theme === "dark" ? "light" : "dark");
    themeChanged();
  };
  document.getElementById("mdg-theme")!.addEventListener("click", toggleTheme);
  systemDark.addEventListener("change", themeChanged);

  // ---- Mermaid ----

  let mermaidLoaded: Promise<void> | undefined;
  let diagramCount = 0;
  const diagramSource = new WeakMap<HTMLElement, string>();

  const loadMermaid = (): Promise<void> =>
    (mermaidLoaded ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/static/mermaid.min.js";
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Could not load Mermaid"));
      document.head.append(script);
    }));

  async function drawDiagrams(elements: Iterable<HTMLElement>, redraw = false): Promise<void> {
    const pending = [...elements].filter((element) => redraw || !diagramSource.has(element));
    if (pending.length === 0) return;
    await loadMermaid();
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: root.dataset.theme === "dark" ? "dark" : "neutral" });
    for (const element of pending) {
      const source = diagramSource.get(element) ?? element.textContent ?? "";
      diagramSource.set(element, source);
      const id = `mdg-diagram-${(diagramCount += 1)}`;
      try {
        element.innerHTML = (await mermaid.render(id, source)).svg;
        element.classList.add("drawn");
      } catch (error) {
        // Show the source with the reason, so a broken diagram is still readable.
        document.getElementById(`d${id}`)?.remove();
        element.classList.remove("drawn");
        const reason = document.createElement("span");
        reason.className = "diagram-error";
        reason.textContent = `Diagram error: ${error instanceof Error ? error.message : String(error)}`;
        element.replaceChildren(source, reason);
      }
    }
  }

  // ---- Copy buttons and tables ----

  const each = (blocks: Element[], selector: string): HTMLElement[] =>
    blocks.flatMap((block) => [...(block.matches(selector) ? [block] : []), ...block.querySelectorAll(selector)]) as HTMLElement[];

  function enhance(blocks: Element[]): void {
    for (const code of each(blocks, ".code")) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "copy";
      button.textContent = "Copy";
      button.addEventListener("click", async () => {
        await navigator.clipboard.writeText(code.querySelector("pre")?.textContent ?? "");
        button.textContent = "Copied";
        setTimeout(() => (button.textContent = "Copy"), 1500);
      });
      code.append(button);
    }
    void drawDiagrams(each(blocks, "pre.mermaid"));
  }

  // ---- Table of contents ----

  let headings: HTMLElement[] = [];

  function buildToc(): void {
    headings = [...article!.querySelectorAll<HTMLElement>("h2[id], h3[id]")];
    toc.replaceChildren();
    if (headings.length < 3) return;
    const list = document.createElement("ul");
    for (const heading of headings) {
      const link = document.createElement("a");
      link.href = `#${encodeURIComponent(heading.id)}`;
      link.textContent = heading.textContent;
      const item = document.createElement("li");
      item.className = heading.tagName.toLowerCase();
      item.append(link);
      list.append(item);
    }
    toc.append(list);
    markCurrentHeading();
  }

  function markCurrentHeading(): void {
    const links = toc.querySelectorAll("a");
    let current = headings.findLastIndex((heading) => heading.getBoundingClientRect().top < 120);
    if (innerHeight + scrollY >= document.body.scrollHeight - 2 && scrollY > 0) current = headings.length - 1;
    links.forEach((link, index) => link.classList.toggle("current", index === current));
  }

  let scrollQueued = false;
  addEventListener("scroll", () => {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      markCurrentHeading();
    });
  }, { passive: true });

  // ---- Live reload ----
  // Compares top-level blocks as the server sent them and replaces only the ones that differ.
  // Untouched blocks keep their DOM: drawn diagrams, open <details>, selections.

  const sentAs = new WeakMap<Element, string>();
  let changed: Element[] = [];
  let nextChange = 0;

  function applyUpdate(html: string): void {
    const template = document.createElement("template");
    template.innerHTML = html;
    // Imported before comparing, so both sides serialize the same way.
    const incoming = [...document.importNode(template.content, true).children];
    const before = [...article!.children];
    const oldKeys = before.map((element) => sentAs.get(element)!);
    const newKeys = incoming.map((element) => element.outerHTML);

    const kept = matchBlocks(oldKeys, newKeys);
    const result = incoming.map((element, index) => {
      const old = kept.get(index);
      if (old !== undefined) return before[old]!;
      sentAs.set(element, newKeys[index]!);
      return element;
    });

    // Keep the first visible surviving block exactly where it is on screen.
    const surviving = new Set(result);
    const anchorBlock = before.find((element) => surviving.has(element) && element.getBoundingClientRect().bottom > 0);
    const anchorTop = anchorBlock?.getBoundingClientRect().top;
    const { scrollX: left, scrollY: top } = window;

    for (const element of before) if (!surviving.has(element)) element.remove();
    result.forEach((element, index) => {
      if (article!.children[index] !== element) article!.insertBefore(element, article!.children[index] ?? null);
    });

    if (anchorBlock && anchorTop !== undefined && top > 0) {
      scrollBy({ top: anchorBlock.getBoundingClientRect().top - anchorTop, behavior: "instant" });
    } else {
      scrollTo({ left, top, behavior: "instant" });
    }

    for (const element of changed) element.classList.remove("changed");
    changed = result.filter((_, index) => !kept.has(index));
    for (const element of changed) element.classList.add("changed");
    nextChange = 0;
    changesButton.hidden = changed.length === 0;
    changesButton.textContent = `${changed.length} ${changed.length === 1 ? "change" : "changes"} ↓`;
    status.textContent = `Updated ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;

    enhance(changed);
    buildToc();
  }

  /** Longest common subsequence after trimming the equal start and end. Maps new index -> old index. */
  function matchBlocks(before: string[], after: string[]): Map<number, number> {
    const pairs = new Map<number, number>();
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) pairs.set(start, start++);
    let endBefore = before.length;
    let endAfter = after.length;
    while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) pairs.set(--endAfter, --endBefore);

    const rows = endBefore - start;
    const columns = endAfter - start;
    if (rows * columns > 4_000_000) return pairs;
    const table = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
    for (let i = rows - 1; i >= 0; i -= 1) {
      for (let j = columns - 1; j >= 0; j -= 1) {
        table[i]![j] = before[start + i] === after[start + j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
      }
    }
    for (let i = 0, j = 0; i < rows && j < columns; ) {
      if (before[start + i] === after[start + j]) pairs.set(start + j++, start + i++);
      else if (table[i + 1]![j]! >= table[i]![j + 1]!) i += 1;
      else j += 1;
    }
    return pairs;
  }

  const showNextChange = (): void => {
    if (changed.length === 0) return;
    changed[nextChange]!.scrollIntoView({ block: "center" });
    nextChange = (nextChange + 1) % changed.length;
  };
  changesButton.addEventListener("click", showNextChange);

  // Polling, not a held-open stream: browsers allow only six open connections per host,
  // so a seventh tab with a stream would hang.
  let version = document.body.dataset.version!;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;

  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    clearTimeout(timer);
    try {
      const url = new URL(location.href);
      url.searchParams.set("since", version);
      const response = await fetch(url);
      if (response.status === 200) {
        const update = (await response.json()) as { version: string; html: string };
        version = update.version;
        applyUpdate(update.html);
      } else if (response.status === 404) {
        status.textContent = "File not found, showing the last version";
        version = "missing";
      }
      if (response.status === 204 && status.dataset.offline) status.textContent = "";
      delete status.dataset.offline;
    } catch {
      status.textContent = "Live reload is off (server stopped)";
      status.dataset.offline = "1";
    }
    polling = false;
    timer = setTimeout(poll, document.hidden ? 30_000 : 1000);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void poll();
  });

  // ---- Keyboard ----

  addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      // Arrows scroll wide code when it has focus.
      if (event.target instanceof Element && event.target.closest("pre, table, video")) return;
      const rel = event.key === "ArrowLeft" ? "prev" : "next";
      document.querySelector<HTMLAnchorElement>(`.pager a[rel=${rel}]`)?.click();
    } else if (event.key === "c") showNextChange();
    else if (event.key === "t") toggleTheme();
  });

  for (const element of article.children) sentAs.set(element, element.outerHTML);
  enhance([...article.children]);
  buildToc();
  document.querySelector('.files [aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  timer = setTimeout(poll, 1000);
});
