import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const captionModules = ["caption-view.mjs", "caption-scroll.mjs", "caption-focus.mjs", "caption-size.mjs",
    "caption-screen-wake-lock.mjs", "caption-lifecycle.mjs", "caption-stop.mjs",
    "transcript-window.mjs", "transcript-review.mjs", "caption-recall-view.mjs"];
const assets = new Map([
  ["/", "services/remote/private-ui/shared.html"],
  ["/remote/app.mjs", "services/remote/private-ui/shared-login.mjs"],
  ["/remote/shared-app.mjs", "services/remote/private-ui/shared-app.mjs"],
  ...["diagnostics.mjs", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"]
    .map(name => ["/remote/" + name, "apps/web/remote/" + name]),
  ["/remote/style.css", "apps/web/styles.css"],
  ...captionModules.map(name => ["/remote/" + name, "apps/web/" + name]),
  ...["edison-qwen3-stream.mjs", "edison-qwen-capture-worklet.mjs", "capture-profile.mjs",
    "edison-audio-pipeline.mjs", "edison-local-asr.mjs", "adaptive-vad.mjs", "input-audio.mjs"]
    .map(name => ["/stt/providers/" + name, "apps/web/stt/providers/" + name]),
]);

// Keep the existing public login assets. New caption modules require a session.
const protectedAssets = new Set([
  "/remote/shared-app.mjs",
  ...captionModules.map(name => "/remote/" + name),
]);
export function isProtectedRemoteAsset(path) { return protectedAssets.has(path); }

// The private page uses the same caption and review markup as the original page.
// Only the bounded, reviewed panels are included. Provider selectors and other
// original-page features remain outside these fragments.
function sharedFragment(html, name) {
  const start = "<!-- shared-caption-" + name + ":start -->";
  const end = "<!-- shared-caption-" + name + ":end -->";
  if (html.split(start).length !== 2 || html.split(end).length !== 2 ||
      html.indexOf(end) < html.indexOf(start)) throw new Error("Invalid shared caption fragment");
  return html.slice(html.indexOf(start) + start.length, html.indexOf(end));
}
async function renderPrivatePage(raw, origin) {
  const original = await readFile(resolve(root, "apps/web/index.html"), "utf8");
  const panel = sharedFragment(original, "panel")
    .replace(/(<p id="stt-privacy-notice"[^>]*>)[\s\S]*?(<\/p>)/,
      "$1開始後，音訊會傳送至私人 HearLens 服務與 Edison 本機辨識。請先告知對話者。$2")
    .replace(/(<p id="caption-health-hint"[^>]*>)[\s\S]*?(<\/p>)/,
      "$1若持續收到語音卻沒有字幕，請停止後重新開始。$2");
  const recall = sharedFragment(original, "recall")
    .replace(/<div class="recall-actions">[\s\S]*?<\/div>/, "")
    .replace(/(<p class="hint">)[\s\S]*?(<\/p>)/,
      "$1字幕僅暫存在目前頁面，關閉服務或頁面後清除。$2");
  return Buffer.from(raw.toString("utf8")
    .replace("<!-- insert-shared-caption-panel -->", panel)
    .replace("<!-- insert-shared-caption-recall -->", recall)
    .replace('<meta name="hearlens-origin" content="">', '<meta name="hearlens-origin" content="' + origin + '">'));
}
// The running controller can retain its original page until the owner opts in.
const legacyAssets = new Map([
  ["/", "services/remote/private-ui/legacy.html"],
  ["/remote/app.mjs", "services/remote/private-ui/legacy-app.mjs"],
  ...["diagnostics.mjs", "style.css", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"]
    .map(name => ["/remote/" + name, "apps/web/remote/" + name]),
  ...["edison-qwen3-stream.mjs", "edison-qwen-capture-worklet.mjs", "adaptive-vad.mjs", "input-audio.mjs"]
    .map(name => ["/stt/providers/" + name, "apps/web/stt/providers/" + name]),
  ...["capture-profile.mjs", "edison-audio-pipeline.mjs", "edison-local-asr.mjs"]
    .map(name => ["/stt/providers/" + name, "services/remote/private-ui/providers/" + name]),
]);
export function selectRemoteAssetRenderer(config) {
  return config.sharedCaptionUi === true ? serveRemoteAsset : serveLegacyRemoteAsset;
}
const types = new Map([
  [".html", "text/html; charset=utf-8"], [".css", "text/css; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"], [".png", "image/png"],
  [".webmanifest", "application/manifest+json"],
]);

export function serveRemoteAsset(request, response, path, origin) {
  return serveAsset(request, response, path, origin, false);
}
export function serveLegacyRemoteAsset(request, response, path, origin) {
  return serveAsset(request, response, path, origin, true);
}
async function serveAsset(request, response, path, origin, legacy) {
  const asset = (legacy ? legacyAssets : assets).get(path);
  if (!asset || !["GET", "HEAD"].includes(request.method)) return false;
  try {
    const file = resolve(root, asset);
    const raw = await readFile(file);
    const body = legacy ? (path === "/" ? Buffer.from(raw.toString("utf8").replace(
      '<meta name="hearlens-origin" content="">', '<meta name="hearlens-origin" content="' + origin + '">')) : raw) :
      path === "/" ? await renderPrivatePage(raw, origin) :
      path === "/remote/style.css" ? Buffer.concat([raw, Buffer.from("\n"),
        await readFile(resolve(root, "services/remote/private-ui/private.css"))]) : raw;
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
