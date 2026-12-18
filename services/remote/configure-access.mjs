import { writeFile, rename, unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { readConfig } from "./runtime.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";
import { remoteSettings } from "./access-origin.mjs";

const [action, path, value] = process.argv.slice(2);
if (!path || !["password", "origin", "clear-origin"].includes(action)) throw new Error("Invalid configuration action.");
const config = await readConfig(path);
if (action === "password") {
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 256) throw new Error("Password is too long.");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  try { config.password = await createPasswordRecord(bytes.toString("utf8")); }
  finally { bytes.fill(0); for (const chunk of chunks) chunk.fill(0); }
} else if (action === "origin") {
  const remote = remoteSettings({ accessOrigin: value });
  if (!remote) throw new Error("A canonical HTTPS origin is required.");
  config.accessOrigin = remote.origin;
  delete config.remote;
} else {
  delete config.accessOrigin;
  delete config.remote;
}
if (action === "password") delete config.remote;
const temporary = join(dirname(path), ".config-" + randomBytes(16).toString("hex") + ".tmp");
try {
  await writeFile(temporary, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  await rename(temporary, path);
} finally { await unlink(temporary).catch(() => {}); }
console.log("Configuration updated.");
