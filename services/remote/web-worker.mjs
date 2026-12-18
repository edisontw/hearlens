import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const web = resolve(root, "apps/web");
const audiogram = resolve(root, "packages/audiogram/audiogram.mjs");
const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid port");
const types = new Map([
  [".html", "text/html; charset=utf-8"], [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"], [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"], [".svg", "image/svg+xml"],
  [".png", "image/png"], [".webp", "image/webp"], [".wav", "audio/wav"],
  [".txt", "text/plain; charset=utf-8"], [".webmanifest", "application/manifest+json"],
]);
const server = createServer(async (request, response) => {
  if (!["GET", "HEAD"].includes(request.method)) {
    response.writeHead(405, { allow: "GET, HEAD" }).end();
    return;
  }
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const file = pathname === "/audiogram-domain.mjs" ? audiogram :
      resolve(web, "." + (pathname === "/" ? "/index.html" : pathname));
    const rel = relative(web, file);
    if (file !== audiogram && (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))) {
      response.writeHead(403).end();
      return;
    }
    const info = await stat(file);
    if (!info.isFile()) throw new Error("Not a file");
    response.writeHead(200, {
      "content-type": types.get(extname(file).toLowerCase()) || "application/octet-stream",
      "content-length": info.size, "cache-control": "no-store", "x-content-type-options": "nosniff",
    });
    if (request.method === "HEAD") response.end();
    else createReadStream(file).on("error", () => response.destroy()).pipe(response);
  } catch { if (!response.headersSent) response.writeHead(404); response.end(); }
});
server.on("error", () => process.exit(1));
process.on("disconnect", () => process.exit(0));
server.listen(port, "127.0.0.1", () => process.send?.({ type: "ready", port }));
