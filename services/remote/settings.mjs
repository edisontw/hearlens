import { randomBytes } from "node:crypto";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

export function validLanguage(value) { return ["zh", "auto", "en"].includes(value); }
export function validCaptionMode(value) { return ["live", "quality"].includes(value); }
export async function readSettings(path) {
  try {
    const data = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
    const captionMode = data.captionMode ?? "live";
    if (!validLanguage(data.languageMode) || !validCaptionMode(captionMode)) throw new Error("Invalid HearLens settings.");
    return { languageMode: data.languageMode, captionMode };
  } catch (error) {
    if (error.code === "ENOENT") return { languageMode: "zh", captionMode: "live" };
    throw error;
  }
}
export async function writeSettings(path, languageMode, captionMode = "live") {
  if (!validLanguage(languageMode) || !validCaptionMode(captionMode)) throw new Error("Invalid settings.");
  const temporary = join(dirname(path), ".settings-" + randomBytes(16).toString("hex") + ".tmp");
  try {
    await writeFile(temporary, JSON.stringify({ languageMode, captionMode }) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(() => {}); }
  return { languageMode, captionMode };
}
