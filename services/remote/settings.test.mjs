import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { readSettings, writeSettings } from "./settings.mjs";

test("settings default to Chinese and persist only supported languages", async () => {
  const root = await realpath(tmpdir()), directory = await mkdtemp(join(root, "hearlens-settings-test-"));
  const path = join(directory, "settings.json");
  try {
    assert.deepEqual(await readSettings(path), { languageMode: "zh", captionMode: "live" });
    await writeSettings(path, "auto", "quality");
    assert.deepEqual(await readSettings(path), { languageMode: "auto", captionMode: "quality" });
    await writeSettings(path, "en");
    await assert.rejects(writeSettings(path, "other"));
    assert.deepEqual(await readSettings(path), { languageMode: "en", captionMode: "live" });
  } finally {
    const actual = await realpath(directory);
    if (dirname(actual) === root && basename(actual).startsWith("hearlens-settings-test-"))
      await rm(actual, { recursive: true, force: true });
  }
});
