import assert from "node:assert/strict";
import test from "node:test";
import { EdisonQwen3StreamProvider } from "./stt/providers/edison-qwen3-stream.mjs";
import { completeSessionTranscriptText } from "./transcript-window.mjs";

import {
  installOpenCC,
  toTaiwanTraditional,
} from "./zh-display.js";

test("display conversion uses OpenCC cn to tw without phrase localization", () => {
  let options = null;

  installOpenCC({
    Converter(value) {
      options = value;
      return (text) => text
        .replaceAll("汉", "漢")
        .replaceAll("语", "語");
    },
  });

  assert.deepEqual(options, {
    from: "cn",
    to: "tw",
  });
  assert.equal(toTaiwanTraditional("汉语 OpenAI"), "漢語 OpenAI");
});

test("Qwen caption events and export preserve terms, numbers and supplied units", () => {
  installOpenCC({
    Converter(options) {
      assert.deepEqual(options, { from: "cn", to: "tw" });
      return (text) => text;
    },
  });

  const inputs = [
    "通過率 97.4%，分析條件 3%/2 mm。",
    "光線透過率與透過檢查。",
    "處方 2 Gy，30 次；網格 2 mm；增加 8 MU。",
    "處方 2，30 次；網格 2；增加 8。",
    "透過率 97.4%。",
  ];
  const partials = [];
  const finals = [];
  const provider = new EdisonQwen3StreamProvider({
    onPartial: ({ text }) => {
      if (text) partials.push(toTaiwanTraditional(text));
    },
    onFinal: ({ text }) => finals.push({ text: toTaiwanTraditional(text) }),
  });
  for (const text of inputs) {
    provider.handleMessage({ data: JSON.stringify({ type: "partial", text }) }, 0);
    provider.handleMessage({ data: JSON.stringify({ type: "final", text }) }, 0);
  }

  assert.deepEqual(partials, inputs);
  assert.deepEqual(finals.map((item) => item.text), inputs);
  assert.equal(completeSessionTranscriptText(finals), inputs.join("\n"));
});
