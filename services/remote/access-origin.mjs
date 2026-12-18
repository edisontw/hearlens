export function remoteSettings(config) {
  try {
    const value = config.accessOrigin;
    if (typeof value !== "string") return null;
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" ||
        url.search || url.hash || value.replace(/\/$/, "") !== url.origin ||
        !url.hostname || /[^a-z0-9.\-\[\]:]/i.test(url.hostname)) return null;
    return { origin: url.origin, host: url.host };
  } catch { return null; }
}
