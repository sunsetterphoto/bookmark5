import { describe, expect, it } from "vitest";
import { buildPreviewRule } from "../src/lib/preview-rules";
import { previewMode } from "../src/lib/preview-rules";

describe("buildPreviewRule", () => {
  it("builds a header-stripping rule scoped to extension sub_frames of the previewed host", () => {
    expect(buildPreviewRule("abc123", "heise.de", 4242)).toEqual({
      id: 4242,
      action: {
        type: "modifyHeaders",
        responseHeaders: [
          { header: "x-frame-options", operation: "remove" },
          { header: "content-security-policy", operation: "remove" },
        ],
      },
      condition: { resourceTypes: ["sub_frame"], initiatorDomains: ["abc123"], requestDomains: ["heise.de"] },
    });
  });
  it("strips a leading www. from the host", () => {
    expect(buildPreviewRule("x", "www.heise.de", 1000).condition.requestDomains).toEqual(["heise.de"]);
  });
});

describe("previewMode", () => {
  it("uses an iframe only for public web URLs", () => {
    expect(previewMode("https://heise.de/a")).toBe("iframe");
    expect(previewMode("http://example.com")).toBe("iframe");
  });
  it("uses the card for lan, internal and odd URLs without throwing", () => {
    for (const u of ["http://192.168.1.5:8080", "chrome://settings", "javascript:void(0)", "file:///C:/x", "data:text/html,hi", ""]) {
      expect(previewMode(u)).toBe("card");
    }
  });
});
