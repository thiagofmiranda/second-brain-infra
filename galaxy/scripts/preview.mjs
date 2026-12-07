// Local preview without Cloudflare: serves public/ and answers /graph.json with
// sample/graph.sample.json, or with a file given as the first argument
// (e.g. the output of `brain-core graph`). /note answers made-up text. Listens on localhost only.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../public/", import.meta.url));
const graphFile = process.argv[2] ?? fileURLToPath(new URL("../sample/graph.sample.json", import.meta.url));
const port = Number(process.env.PORT ?? 8787);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  try {
    if (path === "/note") {
      // Made-up text for the panel, built from the graph: the preview has no note text.
      const graph = JSON.parse(await readFile(graphFile, "utf-8"));
      const id = new URL(req.url, "http://x").searchParams.get("path");
      const node = graph.nodes.find((n) => n.id === id);
      if (!node) return res.writeHead(404, { "Content-Type": types[".json"] }).end("{}");
      const linked = graph.links.filter((l) => l.source === id || l.target === id).map((l) => (l.source === id ? l.target : l.source));
      const title = (p) => graph.nodes.find((n) => n.id === p)?.title ?? p;
      const content = [
        "---", "type: sample", "---", `# ${node.title}`, "",
        "Preview text, made up from the graph: the local preview has **no note text**.", "",
        "## Linked", ...linked.slice(0, 6).map((p) => `- [[${title(p)}]]`), "",
        "> A quote, `inline code` and a [web link](https://example.com).", "",
        "- [x] done item", "- [ ] open item", "", "```", "code block", "```",
      ].join("\n");
      res.writeHead(200, { "Content-Type": types[".json"], "Cache-Control": "no-store" });
      return res.end(JSON.stringify({ path: id, title: node.title, trusted: !id.startsWith("raw/"), mtime: 0, content }));
    }
    if (path === "/graph.json") {
      const body = await readFile(graphFile);
      res.writeHead(200, { "Content-Type": types[".json"], "Cache-Control": "no-store" });
      return res.end(body);
    }
    const file = resolve(root, "." + (path.endsWith("/") ? path + "index.html" : path));
    const rel = relative(root, file);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("outside");
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`galaxy preview on http://localhost:${port} (graph: ${graphFile})`));
