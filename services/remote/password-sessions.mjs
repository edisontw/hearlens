import { randomBytes, scrypt as derive, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(derive);
const options = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const lifetime = 8 * 60 * 60 * 1000;
const windowMs = 60 * 1000;
const maxAttempts = 8;

export function validPasswordRecord(record) {
  return record?.algorithm === "scrypt-v1" && typeof record.salt === "string" &&
    /^[a-f0-9]{32}$/.test(record.salt) && typeof record.hash === "string" && /^[a-f0-9]{64}$/.test(record.hash);
}

export async function createPasswordRecord(password) {
  if (typeof password !== "string" || password.length < 12 || Buffer.byteLength(password, "utf8") > 256) {
    throw new Error("Password must contain at least 12 characters and at most 256 UTF-8 bytes.");
  }
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32, options);
  return { algorithm: "scrypt-v1", salt: salt.toString("hex"), hash: hash.toString("hex") };
}

async function verify(password, record) {
  if (!validPasswordRecord(record) || typeof password !== "string" || Buffer.byteLength(password, "utf8") > 256) return false;
  const actual = await scrypt(password, Buffer.from(record.salt, "hex"), 32, options);
  return timingSafeEqual(actual, Buffer.from(record.hash, "hex"));
}

export function createPasswordSessions({ now = Date.now } = {}) {
  const sessions = new Map();
  let record, signature = "", attempts = [], verifying = false, epoch = 0;
  function reset() { sessions.clear(); epoch++; }
  function update(next) {
    const nextSignature = validPasswordRecord(next) ? next.algorithm + ":" + next.salt + ":" + next.hash : "";
    const changed = signature !== nextSignature;
    if (changed) { reset(); attempts = []; signature = nextSignature; }
    record = nextSignature ? next : null;
    return changed;
  }
  function cookieName(mode) { return mode === "remote" ? "__Host-hearlens_session" : "hearlens_local_session"; }
  function tokenFrom(request, mode) {
    const name = cookieName(mode);
    const value = String(request.headers.cookie || "").split(";").map(part => part.trim())
      .filter(part => part.startsWith(name + "="));
    if (value.length !== 1) return null;
    const token = value[0].slice(name.length + 1);
    return /^[a-f0-9]{64}$/.test(token) ? token : null;
  }
  function lookup(request, mode, origin) {
    const token = tokenFrom(request, mode);
    const session = token && sessions.get(token);
    if (!session || session.expires <= now() || session.mode !== mode || session.origin !== origin) {
      if (token && session?.expires <= now()) sessions.delete(token);
      return null;
    }
    return { token, expires: session.expires };
  }
  function cookie(mode, token, maxAge) {
    return cookieName(mode) + "=" + token + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + maxAge +
      (mode === "remote" ? "; Secure" : "");
  }
  async function confirm(password) {
    const time = now();
    attempts = attempts.filter(t => t > time - windowMs);
    if (!record) return { status: 503 };
    if (verifying || attempts.length >= maxAttempts) return { status: 429 };
    attempts.push(time);
    verifying = true;
    const current = signature, currentEpoch = epoch;
    let ok;
    try { ok = await verify(password, record); } finally { verifying = false; }
    if (!ok || current !== signature || currentEpoch !== epoch) return { status: 401 };
    attempts = [];
    return { status: 200 };
  }
  async function login(password, mode, origin) {
    const result = await confirm(password);
    if (result.status !== 200) return result;
    const time = now();
    for (const [key, value] of sessions) if (value.expires <= time) sessions.delete(key);
    if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
    const token = randomBytes(32).toString("hex");
    sessions.set(token, { mode, origin, expires: time + lifetime });
    return { status: 200, cookie: cookie(mode, token, Math.floor(lifetime / 1000)) };
  }
  function logout(request, mode) {
    const token = tokenFrom(request, mode);
    if (token) sessions.delete(token);
    return { token, cookie: cookie(mode, "", 0) };
  }
  function active(token) { return Boolean(token && sessions.get(token)?.expires > now()); }
  return { update, reset, lookup, confirm, login, logout, active, get configured() { return Boolean(record); } };
}
