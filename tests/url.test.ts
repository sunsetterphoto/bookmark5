import { describe, expect, it } from "vitest";
import { normalizeUrl, urlKind } from "../src/lib/url";

describe("normalizeUrl", () => {
  it("normalizes scheme, www, utm, fragment and trailing slash", () => {
    expect(normalizeUrl("http://www.Heise.de/news/?utm_source=x&a=1#top")).toBe("https://heise.de/news?a=1");
  });
  it("keeps other query params in original order", () => {
    expect(normalizeUrl("https://example.com/p?b=2&utm_medium=m&a=1")).toBe("https://example.com/p?b=2&a=1");
  });
  it("strips only one trailing slash and keeps the root path", () => {
    expect(normalizeUrl("https://example.com/")).toBe("https://example.com");
    expect(normalizeUrl("https://example.com/a//")).toBe("https://example.com/a/");
  });
  it("returns non-http(s) URLs unchanged", () => {
    expect(normalizeUrl("chrome://settings")).toBe("chrome://settings");
    expect(normalizeUrl("javascript:void(0)")).toBe("javascript:void(0)");
    expect(normalizeUrl("file:///C:/x.html")).toBe("file:///C:/x.html");
  });
  it("returns unparsable input unchanged", () => {
    expect(normalizeUrl("not a url")).toBe("not a url");
    expect(normalizeUrl("")).toBe("");
  });
  it("keeps non-default ports", () => {
    expect(normalizeUrl("http://192.168.1.10:8080/")).toBe("https://192.168.1.10:8080");
  });
});

describe("urlKind", () => {
  it("classifies web", () => {
    expect(urlKind("https://heise.de/")).toBe("web");
    expect(urlKind("http://172.32.0.1/")).toBe("web");
  });
  it("classifies lan", () => {
    expect(urlKind("https://192.168.1.10:8080/")).toBe("lan");
    expect(urlKind("http://10.0.0.5/")).toBe("lan");
    expect(urlKind("http://172.16.0.1/")).toBe("lan");
    expect(urlKind("http://127.0.0.1:3000/")).toBe("lan");
    expect(urlKind("http://localhost:5173/")).toBe("lan");
    expect(urlKind("http://nas.local/")).toBe("lan");
    expect(urlKind("http://app.localhost/")).toBe("lan");
  });
  it("classifies CGNAT / Tailscale, link-local, single-label and home-network names as lan", () => {
    for (const u of [
      "http://100.64.0.1/",
      "http://100.127.255.254:8080/",
      "https://myhost.example-tailnet.ts.net/",
      "http://169.254.10.20/",
      "http://nas/",
      "http://nas:5000/",
      "http://router.lan/",
      "http://printer.home.arpa/",
      "http://service.internal/",
      "http://[fd12:3456::1]/",
      "http://[fc00::1]:8080/",
      "http://[fe80::1]/",
      "http://[FEBF::1]/",
    ]) {
      expect(urlKind(u), u).toBe("lan");
    }
  });
  it("keeps neighbours of the private ranges as web", () => {
    for (const u of [
      "http://100.63.255.255/",
      "http://100.128.0.1/",
      "http://169.253.0.1/",
      "http://[2001:db8::1]/",
      "http://[fec0::1]/",
      "http://[fc::1]/",
      "https://ts.net.example.org/",
      "https://example.lan.org/",
    ]) {
      expect(urlKind(u), u).toBe("web");
    }
  });
  it("classifies internal", () => {
    for (const u of ["javascript:void(0)", "chrome://settings", "brave://settings", "about:blank", "file:///x", "data:text/html,hi"]) {
      expect(urlKind(u)).toBe("internal");
    }
  });
  it("classifies other", () => {
    expect(urlKind("ftp://example.com/")).toBe("other");
    expect(urlKind("garbage")).toBe("other");
    expect(urlKind("")).toBe("other");
  });
});
