export const qualityModel = "qwen3-asr-1.7b-q8";
export const qualityLoadPath = "/api/v1/asr/models/" + qualityModel + "/load";
export const batchPath = "/v1/audio/transcriptions";
const MAX_BODY = 192 * 1024;
const MAX_WAV = 44 + 5 * 16000 * 2;

function invalid(status = 400) {
  const error = new Error("分段音訊格式或大小無效。");
  error.status = status;
  return error;
}

async function boundedBody(request) {
  const length = Number(request.headers["content-length"] || 0);
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY) {
    request.resume();
    throw invalid(413);
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    const cleanup = () => {
      request.off("data", data);
      request.off("end", end);
      request.off("aborted", aborted);
      request.off("error", aborted);
    };
    const aborted = () => { cleanup(); reject(invalid()); };
    const data = chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        cleanup();
        request.resume();
        reject(invalid(413));
      } else chunks.push(chunk);
    };
    const end = () => { cleanup(); resolve(Buffer.concat(chunks)); };
    request.on("data", data);
    request.once("end", end);
    request.once("aborted", aborted);
    request.once("error", aborted);
  });
}

export async function prepareBatchRequest(request) {
  const contentType = request.headers["content-type"] || "";
  if (!/^multipart\/form-data\s*;/i.test(contentType)) { request.resume(); throw invalid(); }
  const body = await boundedBody(request);
  let form;
  try { form = await new Response(body, { headers: { "content-type": contentType } }).formData(); }
  catch { throw invalid(); }
  const required = ["file", "model", "language", "response_format", "task_class", "transient"];
  const keys = [...form.keys()];
  if (keys.length !== required.length || required.some(key => form.getAll(key).length !== 1) ||
      form.get("model") !== qualityModel || !["zh", "en", "auto"].includes(form.get("language")) ||
      form.get("response_format") !== "verbose_json" || form.get("task_class") !== "interactive" ||
      form.get("transient") !== "true") throw invalid();
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function" || file.size <= 44 || file.size > MAX_WAV) throw invalid();
  const wav = Buffer.from(await file.arrayBuffer());
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.readUInt32LE(4) !== wav.length - 8 ||
      wav.toString("ascii", 8, 16) !== "WAVEfmt " || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 ||
      wav.readUInt32LE(24) !== 16000 || wav.readUInt32LE(28) !== 32000 ||
      wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16 ||
      wav.toString("ascii", 36, 40) !== "data" || wav.readUInt32LE(40) !== wav.length - 44 ||
      (wav.length - 44) % 2) throw invalid();
  const forwarded = new FormData();
  forwarded.append("file", new Blob([wav], { type: "audio/wav" }), "hearlens-segment.wav");
  forwarded.append("model", qualityModel);
  forwarded.append("language", form.get("language"));
  forwarded.append("response_format", "verbose_json");
  forwarded.append("task_class", "interactive");
  forwarded.append("transient", "true");
  return forwarded;
}

export async function readBatchResult(response) {
  if (response.headers.get("x-edison-transient") !== "true") throw new Error("cleanup");
  const length = Number(response.headers.get("content-length") || 0);
  if (length > 1024 * 1024) throw new Error("result");
  const raw = await response.text();
  if (raw.length > 1024 * 1024) throw new Error("result");
  const data = JSON.parse(raw);
  if (data.model !== qualityModel || typeof data.text !== "string" || data.text.length > 32000 ||
      (!data.text.trim() && data.no_speech !== true)) throw new Error("result");
  const segments = Array.isArray(data.segments) ? data.segments.slice(0, 256).flatMap(segment => {
    if (typeof segment?.text !== "string" || segment.text.length > 32000 ||
        !Number.isFinite(segment.start) || !Number.isFinite(segment.end) ||
        segment.start < 0 || segment.end < segment.start || segment.end > 6) return [];
    return [{ text: segment.text, start: segment.start, end: segment.end }];
  }) : [];
  return { model: qualityModel, text: data.text, segments,
    duration: Number.isFinite(data.duration) ? Math.min(5, Math.max(0, data.duration)) : null,
    ...(data.no_speech === true ? { no_speech: true } : {}) };
}
