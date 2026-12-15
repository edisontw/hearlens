import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SCRIPT_PATH), "..", "..");
const LIVE_RUNNER = resolve(REPO_ROOT, "tools/edison-live-acceptance.mjs");

function argument(name, fallback = undefined) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function outsideRepo(path) {
  const candidate = process.platform === "win32" ? path.toLowerCase() : path;
  const root = process.platform === "win32" ? REPO_ROOT.toLowerCase() : REPO_ROOT;
  return candidate !== root && !candidate.startsWith(root + sep);
}

export function nearestRank(values, fraction) {
  if (!values.length) return null;
  if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) {
    throw new RangeError("fraction must be in (0, 1]");
  }
  const sorted = [...values].sort((left, right) => left - right);
  return Number(sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)].toFixed(1));
}

function summary(values) {
  return {
    count: values.length,
    median: nearestRank(values, 0.5),
    p95NearestRank: nearestRank(values, 0.95),
    max: nearestRank(values, 1),
  };
}

export function aggregateReports(reports, warmupRuns = 1) {
  const scored = reports.slice(warmupRuns).filter(report => report?.e2eLatency?.measurementValid === true);
  const first = scored.map(report => report.e2eLatency.fixtureActivityToFirstCaptionMs);
  const partial = scored.map(report => report.e2eLatency.fixtureActivityToFirstPartialMs).filter(Number.isFinite);
  const final = scored.map(report => report.e2eLatency.lastFixtureActivityToFinalCaptionMs);
  const streamRtf = scored.map(report => report.edisonApi?.streaming?.realtimeFactor).filter(Number.isFinite);
  const allValid = reports.filter(report => report?.e2eLatency?.measurementValid === true);
  const toGate = (measurement, limitMs) => {
    const p95 = measurement.p95NearestRank;
    return {
      status: p95 === null ? "NOT TESTED" : p95 <= limitMs ? "PASS (FIXTURE PROXY ONLY)" : "FAIL (FIXTURE PROXY)",
      thresholdMs: limitMs,
      p95Ms: p95,
      equivalentToSpeechOnsetOrHumanUtteranceEnd: false,
    };
  };
  const firstSummary = summary(first);
  const finalSummary = summary(final);
  const coldLoads = reports.reduce((total, report) =>
    total + Number(report?.edisonApi?.modelCache?.coldLoads || 0), 0);
  const warmRequests = reports.reduce((total, report) =>
    total + Number(report?.edisonApi?.modelCache?.warmRequests || 0), 0);
  return {
    schemaVersion: 1,
    evidence: "Repeated real Chromium UI and loopback Edison model inference using a fixed HearLens virtual-microphone WAV fixture",
    evaluation: {
      sessionCount: reports.length,
      warmupSessionsExcludedFromPercentiles: warmupRuns,
      scoredSessionCount: scored.length,
      invalidMeasurementSessions: reports.length - allValid.length,
      percentileMethod: "nearest rank: sorted[ceil(p*n)-1]",
      fixtureActivityMethod: "20 ms multichannel RMS windows at or above -45 dBFS; sustained runs of at least 80 ms; fixture recording provenance is undocumented",
    },
    metrics: {
      fixtureActivityToFirstCaptionMs: firstSummary,
      fixtureActivityToFirstPartialMs: summary(partial),
      lastFixtureActivityToFinalCaptionMs: finalSummary,
      streamingRealtimeFactor: summary(streamRtf),
    },
    modelCacheObservability: {
      reportedColdLoads: coldLoads,
      reportedWarmRequests: warmRequests,
      status: coldLoads + warmRequests > 0 ? "PARTIAL" : "NOT INSTRUMENTED BY SELECTED ENGINE",
    },
    provisionalComparisons: {
      firstCaption: toGate(firstSummary, 1500),
      firstPartial: toGate(summary(partial), 1500),
      finalCaption: toGate(finalSummary, 2500),
    },
    sessionOutcomes: reports.map((report, index) => ({
      session: index + 1,
      warmupExcluded: index < warmupRuns,
      measurementValid: report?.e2eLatency?.measurementValid === true,
      firstCaptionMs: report?.e2eLatency?.fixtureActivityToFirstCaptionMs ?? null,
      firstPartialMs: report?.e2eLatency?.fixtureActivityToFirstPartialMs ?? null,
      finalCaptionMs: report?.e2eLatency?.lastFixtureActivityToFinalCaptionMs ?? null,
      streamRtf: report?.edisonApi?.streaming?.realtimeFactor ?? null,
      asrRequests: report?.audioCoverage?.asrRequests ?? null,
      streamFrames: report?.audioCoverage?.streamFrames ?? null,
      cleanupPassed: report?.cleanup?.allDeleted === true,
    })),
  };
}

async function run() {
  const runCount = Number(argument("--runs", "20"));
  const warmupRuns = Number(argument("--warmup-runs", "1"));
  const outputRootArgument = argument("--out-dir");
  const model = argument("--model", "qwen3-asr-1.7b-q8");
  const provider = argument("--provider", "edison-local-asr");
  const playSeconds = Number(argument("--play-seconds", "12"));
  if (!Number.isInteger(runCount) || runCount < 2 || runCount > 100) {
    throw new Error("--runs must be an integer from 2 to 100");
  }
  if (!Number.isInteger(warmupRuns) || warmupRuns < 0 || warmupRuns >= runCount) {
    throw new Error("--warmup-runs must be a non-negative integer smaller than --runs");
  }
  if (!outputRootArgument || !isAbsolute(outputRootArgument)) {
    throw new Error("--out-dir must be an absolute local path outside the HearLens checkout");
  }
  const outputRoot = resolve(outputRootArgument);
  if (!outsideRepo(outputRoot)) throw new Error("--out-dir must be outside the HearLens checkout");
  await mkdir(outputRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outputDirectory = resolve(outputRoot, "repeat-live-" + stamp);
  await mkdir(outputDirectory);

  const forwarded = ["--model", model, "--provider", provider, "--play-seconds", String(playSeconds)];
  for (const name of ["--audio", "--input-scale", "--browser-executable", "--edison-url",
    "--disconnected-edison-url"]) {
    const value = argument(name);
    if (value !== undefined) forwarded.push(name, value);
  }
  const reports = [];
  const outcomes = [];
  let consecutiveFailures = 0;
  for (let index = 0; index < runCount; index += 1) {
    const reportPath = resolve(outputDirectory, "session-" + String(index + 1).padStart(2, "0") + ".json");
    process.stdout.write("Starting browser ASR session " + (index + 1) + "/" + runCount + "\n");
    const result = spawnSync(process.execPath, [LIVE_RUNNER, ...forwarded, "--report", reportPath], {
      cwd: REPO_ROOT,
      stdio: "inherit",
      windowsHide: true,
    });
    let report = null;
    try {
      report = JSON.parse(await readFile(reportPath, "utf8"));
      const bytes = await readFile(reportPath);
      outcomes.push({ report, sha256: createHash("sha256").update(bytes).digest("hex") });
      reports.push(report);
    } catch {
      outcomes.push({ report: null, sha256: null });
      reports.push(null);
    }
    if (result.error || result.status !== 0 || !report) {
      consecutiveFailures += 1;
      process.stderr.write("Session " + (index + 1) + " failed; receipt status " +
        (result.status === null ? "unavailable" : result.status) + "\n");
      if (consecutiveFailures >= 3) {
        process.stderr.write("Stopping after three consecutive failed sessions.\n");
        break;
      }
    } else {
      consecutiveFailures = 0;
    }
  }
  const aggregate = aggregateReports(reports, warmupRuns);
  aggregate.runner = {
    hearLensCommit: reports.find(report => report?.build?.commit)?.build?.commit || null,
    runnerDirty: reports.find(report => report?.build?.dirty !== undefined)?.build?.dirty ?? null,
    requestedModel: model,
    requestedProvider: provider,
    requestedPlayedSeconds: playSeconds,
    receipts: outcomes.map((item, index) => ({
      session: index + 1,
      file: item.report ? "session-" + String(index + 1).padStart(2, "0") + ".json" : null,
      sha256: item.sha256,
    })),
  };
  const aggregatePath = resolve(outputDirectory, "aggregate.json");
  await writeFile(aggregatePath, JSON.stringify(aggregate, null, 2) + "\n", { flag: "wx" });
  process.stdout.write(JSON.stringify({
    outputDirectory,
    sessionsRun: reports.length,
    scoredSessionCount: aggregate.evaluation.scoredSessionCount,
    firstCaptionProxyP95Ms: aggregate.metrics.fixtureActivityToFirstCaptionMs.p95NearestRank,
    finalCaptionProxyP95Ms: aggregate.metrics.lastFixtureActivityToFinalCaptionMs.p95NearestRank,
    aggregateSha256: createHash("sha256").update(await readFile(aggregatePath)).digest("hex"),
    gatesAreDigitalFixtureProxiesOnly: true,
  }) + "\n");
  if (reports.length !== runCount || aggregate.evaluation.scoredSessionCount !== reports.length - warmupRuns ||
      outcomes.some(item => !item.report || !item.report.cleanup?.allDeleted)) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run().catch(error => {
    process.stderr.write(String(error?.stack || error) + "\n");
    process.exitCode = 1;
  });
}
