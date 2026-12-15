function nearestRank(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)].toFixed(4));
}

export function summarizeWarmWorkerRtf(requests) {
  const items = Array.isArray(requests) ? requests : [];
  const successful = items.filter(item => Number.isInteger(item?.status) && item.status >= 200 && item.status < 300);
  const warm = successful.filter(item => item?.modelCacheHit === true);
  const coldRequestCount = successful.filter(item => item?.modelCacheHit === false).length;
  const unknownCacheStateRequestCount = successful.length - warm.length - coldRequestCount;
  const failedRequestCount = items.length - successful.length;
  const samples = warm.map(item => ({
    audioSeconds: Number(item.duration),
    inferenceMs: Number(item.pipelineTimings?.worker_inference_ms),
  }));
  const valid = samples.filter(item => Number.isFinite(item.audioSeconds) && item.audioSeconds > 0 &&
    Number.isFinite(item.inferenceMs) && item.inferenceMs >= 0);
  const incompleteWarmRequestCount = warm.length - valid.length;
  const status = warm.length === 0 ? "NOT_MEASURED" :
    incompleteWarmRequestCount === 0 ? "MEASURED" : "INCOMPLETE";
  const requestRtfs = valid.map(item => item.inferenceMs / (item.audioSeconds * 1000));
  const totalAudioSeconds = valid.reduce((sum, item) => sum + item.audioSeconds, 0);
  const totalInferenceMs = valid.reduce((sum, item) => sum + item.inferenceMs, 0);

  return {
    status,
    method: "sum worker_inference_ms / sum decoded request audio seconds; warm model-cache-hit requests only",
    overlapPolicy: "overlapping or repeated request audio is counted once per request",
    successfulRequestCount: successful.length,
    failedRequestCount,
    warmRequestCount: warm.length,
    measuredWarmRequestCount: valid.length,
    incompleteWarmRequestCount,
    coldRequestCount,
    unknownCacheStateRequestCount,
    aggregateRtf: status === "MEASURED" && totalAudioSeconds > 0
      ? Number((totalInferenceMs / (totalAudioSeconds * 1000)).toFixed(4)) : null,
    totalAudioSeconds: status === "MEASURED" ? Number(totalAudioSeconds.toFixed(3)) : null,
    totalWorkerInferenceMs: status === "MEASURED" ? Number(totalInferenceMs.toFixed(1)) : null,
    perRequestWarmRtf: {
      count: status === "MEASURED" ? requestRtfs.length : 0,
      p50NearestRank: status === "MEASURED" ? nearestRank(requestRtfs, 0.5) : null,
      p95NearestRank: status === "MEASURED" ? nearestRank(requestRtfs, 0.95) : null,
      max: status === "MEASURED" ? nearestRank(requestRtfs, 1) : null,
    },
  };
}
