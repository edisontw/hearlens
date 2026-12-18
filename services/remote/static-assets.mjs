import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const assets = new Map([
  ["/", "apps/web/remote/index.html"],
  ...["app.mjs", "diagnostics.mjs", "style.css", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"]
    .map(name => ["/remote/" + name, "apps/web/remote/" + name]),
  ...["edison-qwen3-stream.mjs", "edison-qwen-capture-worklet.mjs", "capture-profile.mjs",
    "edison-audio-pipeline.mjs", "edison-local-asr.mjs", "adaptive-vad.mjs", "input-audio.mjs"]
    .map(name => ["/stt/providers/" + name, "apps/web/stt/providers/" + name]),
]);
const types = new Map([
  [".html", "text/html; charset=utf-8"], [".css", "text/css; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"], [".png", "image/png"],
  [".webmanifest", "application/manifest+json"],
]);

export async function serveRemoteAsset(request, response, path, origin) {
  const asset = assets.get(path);
  if (!asset || !["GET", "HEAD"].includes(request.method)) return false;
  try {
    const file = resolve(root, asset);
    const raw = await readFile(file);
    const body = path === "/" ? Buffer.from(raw.toString("utf8").replace(
      '<meta name="hearlens-origin" content="">', '<meta name="hearlens-origin" content="' + origin + '">')) : raw;
    const websocketOrigin = origin.replace(/^http/, "ws");
    response.writeHead(200, {
      "content-type": types.get(extname(file)), "content-length": body.length,
      "cache-control": "no-store", "x-content-type-options": "nosniff",
      "x-frame-options": "DENY", "referrer-policy": "same-origin",
      "permissions-policy": "microphone=(self), camera=(), geolocation=()",
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; " +
        "connect-src 'self' " + websocketOrigin + "; img-src 'self'; manifest-src 'self'; " +
        "worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch {
    if (!response.headersSent) response.writeHead(404, { "cache-control": "no-store" });
    response.end();
  }
  return true;
}
