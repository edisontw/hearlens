// Live checks receive a password on stdin and never log it.
export async function loginForChecks(origin) {
  if (!process.argv.includes("--password-stdin")) throw new Error("Pass --password-stdin or use Invoke-HearLensCheck.ps1.");
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 256) throw new Error("Password is too long.");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  try {
    const response = await fetch(origin + "/api/auth/login", {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ password: bytes.toString("utf8") }), redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("HearLens login returned " + response.status);
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    if (!cookie || !/^(?:hearlens_local_session|__Host-hearlens_session)=[a-f0-9]{64}$/.test(cookie)) {
      throw new Error("HearLens did not return a session.");
    }
    return cookie;
  } finally { bytes.fill(0); for (const chunk of chunks) chunk.fill(0); }
}
