// Optional entry verification. Set HEARLENS_Q8_ENTRY to the loopback
// private entry and use this loader with the synthetic caption tests.
import { fileURLToPath } from "node:url";
import { relative, sep } from "node:path";

const served = new Set(["edison-local-asr.mjs", "edison-audio-pipeline.mjs",
  "adaptive-vad.mjs", "input-audio.mjs", "capture-profile.mjs"]);

export async function load(url, context, nextLoad) {
  const origin = process.env.HEARLENS_Q8_ENTRY;
  if (!origin || !url.startsWith("file:")) return nextLoad(url, context);
  if (origin !== "http://127.0.0.1:18445") throw Error("Unexpected test origin");
  const parsed = new URL(url);
  const name = relative(process.cwd(), fileURLToPath(parsed)).split(sep).join("/");
  const prefix = "services/remote/private-ui/providers/";
  const asset = name.startsWith(prefix) ? name.slice(prefix.length) : "";
  if (!served.has(asset)) return nextLoad(url, context);
  const response = await fetch(origin + "/stt/providers/" + asset + parsed.search, {
    headers: { referer: origin + "/", "sec-fetch-site": "same-origin" },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error("Private module returned HTTP " + response.status);
  return { format: "module", source: await response.text(), shortCircuit: true };
}
