// Local preview without Cloudflare: serves public/ and answers /graph.json with
// sample/graph.sample.json, or with a file given as the first argument
// (e.g. the output of `brain-core graph`). Listens on localhost only.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../public/", import.meta.url));
const graphFile = process.argv[2] ?? fileURLToPath(new URL("../sample/graph.sample.json", import.meta.url));
const port = Number(process.env.PORT ?? 8787);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  try {
    if (path === "/graph.json") {
      res.writeHead(200, { "Content-Type": types[".json"], "Cache-Control": "no-store" });
      return res.end(await readFile(graphFile));
    }
    const file = resolve(root, normalize("." + (path.endsWith("/") ? path + "index.html" : path)));
    if (!file.startsWith(root.replace(/[\/]$/, "") + sep)) throw new Error("outside");
    res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`galaxy preview on http://localhost:${port} (graph: ${graphFile})`));
