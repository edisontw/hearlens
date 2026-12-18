// Live acceptance uses an existing synthetic input or generated silence. No audio is written.
import { api, connect, audio } from "./stream-check-client.mjs";

let startedService = false, stream, pcm;
try {
  const initial = await api("/api/control/status");
  if (!initial.enabled) {
    await api("/api/control/start", "POST", 240000);
    startedService = true;
  }
  const begin = Date.now();
  await api("/api/v1/asr/models/qwen3-asr-0.6b-vllm/load", "POST", 600000);
  const loadMs = Date.now() - begin;
  pcm = audio();
  stream = await connect();
  stream.text({ op: "start", language: "zh", context: "" });
  await stream.waitFor("started", 180000);
  for (let offset = 0; offset < pcm.length; offset += 32000) {
    stream.audio(pcm.subarray(offset, Math.min(offset + 32000, pcm.length)));
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  stream.text({ op: "stop" });
  const final = await stream.waitFor("final", 180000);
  console.log(JSON.stringify({ loadMs, started: true, seconds: pcm.length / 64000,
    partials: stream.messages.filter(message => message.type === "partial").length,
    finalReceived: true, finalHasText: Boolean(final.text) }));
} finally {
  stream?.socket.destroy();
  pcm?.fill(0);
  if (startedService) await api("/api/control/stop", "POST", 30000).catch(() => {});
}
