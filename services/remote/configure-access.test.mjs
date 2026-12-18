import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createPasswordSessions } from "./password-sessions.mjs";

const tool = fileURLToPath(new URL("./configure-access.mjs", import.meta.url));
test("configuration tool stores only a password hash and updates the origin atomically", async () => {
  const root = await realpath(tmpdir());
  const directory = await mkdtemp(join(root, "hearlens-config-test-"));
  const path = join(directory, "config.json");
  const password = "synthetic fixture password 123";
  try {
    const initial = { version: 1, instanceId: randomUUID(), token: randomBytes(32).toString("hex"),
      controlPort: 18443, webPort: 18444, edisonRoot: resolve(directory, "edison") };
    await writeFile(path, JSON.stringify(initial));
    function run(action, value, input) {
      const result = spawnSync(process.execPath, [tool, action, path, ...(value ? [value] : [])],
        { input, encoding: "utf8", windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
      assert.ok(!result.stdout.includes(password) && !result.stderr.includes(password));
    }
    run("password", null, Buffer.from(password));
    let config = JSON.parse(await readFile(path, "utf8"));
    assert.ok(!JSON.stringify(config).includes(password));
    const sessions = createPasswordSessions();
    sessions.update(config.password);
    assert.equal((await sessions.login(password, "local", "http://127.0.0.1:18445")).status, 200);
    const savedPassword = config.password;
    run("origin", "https://hearlens.example.test");
    config = JSON.parse(await readFile(path, "utf8"));
    assert.equal(config.accessOrigin, "https://hearlens.example.test");
    assert.deepEqual(config.password, savedPassword);
    run("caption-ui", "shared");
    config = JSON.parse(await readFile(path, "utf8"));
    assert.equal(config.sharedCaptionUi, true);
    assert.equal(config.accessOrigin, "https://hearlens.example.test");
    assert.deepEqual(config.password, savedPassword);
    run("caption-ui", "legacy");
    config = JSON.parse(await readFile(path, "utf8"));
    assert.equal(config.sharedCaptionUi, undefined);
    assert.deepEqual(config.password, savedPassword);
    const invalid = spawnSync(process.execPath, [tool, "caption-ui", path, "invalid"], { windowsHide: true });
    assert.notEqual(invalid.status, 0);
    run("clear-origin");
    config = JSON.parse(await readFile(path, "utf8"));
    assert.equal(config.accessOrigin, undefined);
    assert.ok(config.password.hash);
  } finally {
    const actual = await realpath(directory);
    if (dirname(actual) === root && basename(actual).startsWith("hearlens-config-test-"))
      await rm(actual, { recursive: true, force: true });
  }
});
