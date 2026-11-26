export type UrlKind = "web" | "lan" | "internal" | "other";

const INTERNAL_SCHEMES = ["chrome:", "brave:", "about:", "file:", "javascript:", "data:"];

export function normalizeUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return url;
  const host = u.host.replace(/^www\./, "");
  const auth = u.username ? `${u.username}${u.password ? ":" + u.password : ""}@` : "";
  const path = u.pathname.endsWith("/") ? u.pathname.slice(0, -1) : u.pathname;
  const query = u.search
    .slice(1)
    .split("&")
    .filter((p) => p !== "" && !/^utm_/i.test(p))
    .join("&");
  return `https://${auth}${host}${path}${query ? "?" + query : ""}`;
}

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10: CGNAT, Tailscale
    (a === 169 && b === 254) // link-local
  );
}

/** Loopback, unique-local fc00::/7 or link-local fe80::/10; `host` is URL.hostname (bracketed, lower case). */
function isPrivateIPv6(host: string): boolean {
  if (!host.startsWith("[") || !host.endsWith("]")) return false;
  const h = host.slice(1, -1);
  if (h === "::1") return true;
  // a full first hextet: "fc" alone would be 00fc
  return /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
}

const LAN_SUFFIXES = [".localhost", ".local", ".lan", ".home.arpa", ".internal", ".ts.net"];

/** Hosts of the local network: private IPs, localhost, single-label names ("nas") and home-network suffixes. */
function isLanHost(h: string): boolean {
  if (isPrivateIPv4(h) || isPrivateIPv6(h) || h === "localhost") return true;
  if (!h.startsWith("[") && !h.includes(".")) return true;
  return LAN_SUFFIXES.some((s) => h.endsWith(s));
}

export function urlKind(url: string): UrlKind {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "other";
  }
  if (INTERNAL_SCHEMES.includes(u.protocol)) return "internal";
  if (u.protocol !== "http:" && u.protocol !== "https:") return "other";
  const h = u.hostname.toLowerCase();
  return isLanHost(h) ? "lan" : "web";
}
