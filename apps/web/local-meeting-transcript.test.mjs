import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

import { formatLocalMeetingTranscript } from "./local-meeting-transcript.mjs";
import { recentTranscriptItems } from "./transcript-window.mjs";

const main = readFileSync("apps/web/main.js", "utf8");
const html = readFileSync("apps/web/index.html", "utf8");
const build = JSON.parse(readFileSync("apps/web/build.json", "utf8"));
const edison = readFileSync("apps/web/stt/providers/edison-local-asr.mjs", "utf8");

test("local meeting export retains ordered early finals and relative timestamps", () => {
  const finals = [
    { text: "最早字幕", time: 70_000, segmentTime: 10_000 },
    { text: "中段字幕", time: 85_400, segmentTime: 25_400 },
    { text: "最後字幕", time: 142_000, segmentTime: 82_000 },
  ];
  const exportText = formatLocalMeetingTranscript(finals);

  assert.match(exportText, /\[00:00:00\] 最早字幕/);
  assert.match(exportText, /\[00:00:15\] 中段字幕/);
  assert.match(exportText, /\[00:01:12\] 最後字幕/);
  assert.ok(exportText.indexOf("最早字幕") < exportText.indexOf("中段字幕"));
  assert.ok(exportText.indexOf("中段字幕") < exportText.indexOf("最後字幕"));
  assert.deepEqual(recentTranscriptItems(finals, 142_000, 30_000).map(item => item.text), ["最後字幕"]);
  assert.match(exportText, /最早字幕/);
  assert.equal(formatLocalMeetingTranscript([]), "");
});

test("an interrupted local meeting can export confirmed partial text with an incomplete marker", () => {
  const result = formatLocalMeetingTranscript(
    [{ text: "已確認字幕", time: 1_000 }],
    { incomplete: true },
  );

  assert.match(result, /本次內容可能不完整/);
  assert.match(result, /\[00:00:00\] 已確認字幕/);
  assert.doesNotMatch(result, /講者/);
});

test("explicit local meeting opt-in gates its timestamped export and leaves Gemini default intact", () => {
  assert.match(main, /rawProvider\s*=\s*\(params\.get\("stt"\)\s*\|\|\s*"gemini"\)/);
  assert.match(main, /localMeeting:\s*resolvedProvider\s*===\s*STT_PROVIDER_IDS\.EDISON_LOCAL\s*&&\s*params\.get\("meeting"\)\s*===\s*"local"/);
  assert.match(main, /localMeetingPanel\.hidden\s*=\s*!runtimeSttConfig\.localMeeting/);
  assert.match(main, /copyCompleteTranscript\.hidden\s*=\s*runtimeSttConfig\.localMeeting/);
  assert.match(main, /report\.transcriptState\s*=\s*sessionTranscriptIncomplete\s*\?\s*"incomplete"\s*:\s*"complete"/);
  assert.match(main, /report\.transcript = \[\];\s*report\.finalTranscript = ""/);
  assert.match(html, /id="local-meeting-mode"[^>]*type="checkbox"/);
  assert.match(html, /id="local-meeting-panel"[^>]*hidden/);
  assert.match(html, /Gemini Live（預設）/);
});

test("local stop waits for Edison drain before enabling export; fatal failure marks a partial", () => {
  const stopBody = main.slice(main.indexOf("async function stopSession()"), main.indexOf("async function cleanupFailedStart()"));
  assert.match(stopBody, /await stopCaptionProviderSafely\(/);
  assert.ok(stopBody.indexOf("await stopCaptionProviderSafely(") < stopBody.indexOf("localMeetingTranscriptReady = true"));
  assert.match(main, /sessionTranscriptIncomplete\s*=\s*true/);
  assert.match(main, /formatLocalMeetingTranscript\(sessionFinals,\s*\{\s*incomplete:\s*sessionTranscriptIncomplete\s*\}\)/);
  assert.match(main, /new Blob\(\["\\uFEFF", text\], \{ type: "text\/plain;charset=utf-8" \}\)/);
  assert.match(edison, /if \(hadCapture && this\.currentChunks\.length\) this\.finalizeSegment\("user-stop"\)/);
  assert.match(edison, /await this\.drainQueue\(\)/);
});

test("a saved local meeting cannot be replaced without the explicit new-meeting clear action", () => {
  assert.match(main, /if \(runtimeSttConfig\.localMeeting && sessionFinals\.length\)[\s\S]*?另開新會議/);
  assert.match(main, /localMeetingNew\?\.addEventListener\("click", clearLocalMeetingForNewSession\)/);
  assert.match(main, /window\.confirm\("另開新會議會清除/);
  assert.match(html, /id="local-meeting-new"[^>]*>另開新會議/);
});

test("the static public entry uses the build id while retaining Gemini as its default", () => {
  assert.match(build.buildId, /^20261213-local-meeting-export$/);
  assert.ok(html.includes(`./main.js?v=${build.buildId}`));
  assert.match(main, new RegExp(`const BUILD_ID = "${build.buildId}"`));
});

test("the browser entry remains syntactically valid", () => {
  execFileSync(process.execPath, ["--check", "apps/web/main.js"], { stdio: "pipe" });
});
