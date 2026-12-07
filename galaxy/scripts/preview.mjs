// Local preview without Cloudflare: serves public/ and answers /graph.json with
// sample/graph.sample.json, or with a file given as the first argument
// (e.g. the output of `brain-core graph`). Listens on localhost only.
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
