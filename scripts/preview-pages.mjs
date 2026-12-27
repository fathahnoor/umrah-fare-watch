// Server pratinjau yang meniru perilaku GitHub Pages: dist-pages disajikan
// di subpath /umrah-fare-watch/, path yang tidak ada dijawab 404.html dengan
// status 404 (persis seperti Pages). Dipakai tes subpath dan uji manual.
// Usage: npm run build:pages && npm run preview:pages  (port 4173)
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

export function createPagesServer({ root, basePath = "/umrah-fare-watch/" }) {
  const absRoot = path.resolve(root);
  return createServer((req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === basePath.replace(/\/$/, "")) {
      res.writeHead(301, { Location: basePath });
      res.end();
      return;
    }
    if (!url.pathname.startsWith(basePath)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    let rel = decodeURIComponent(url.pathname.slice(basePath.length));
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    const file = path.resolve(absRoot, rel);
    if (!file.startsWith(absRoot + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
      const fallback = path.join(absRoot, "404.html");
      res.writeHead(404, { "Content-Type": TYPES[".html"] });
      res.end(existsSync(fallback) ? readFileSync(fallback) : "not found");
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(readFileSync(file));
  });
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(here, "..", process.argv[2] || "dist-pages");
  const port = Number.parseInt(process.env.PORT || "4173", 10);
  createPagesServer({ root }).listen(port, () => {
    console.log(`Pratinjau Pages: http://localhost:${port}/umrah-fare-watch/`);
  });
}
