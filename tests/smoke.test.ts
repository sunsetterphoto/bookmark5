import { describe, expect, it } from "vitest";
import manifest from "../public/manifest.json";

describe("manifest", () => {
  it("declares exactly the allowed permissions", () => {
    expect([...manifest.permissions].sort()).toEqual(
      [
        "bookmarks",
        "history",
        "storage",
        "unlimitedStorage",
        "favicon",
        "declarativeNetRequest",
        "offscreen",
        "downloads",
      ].sort(),
    );
  });

  it("overrides the new tab page", () => {
    expect(manifest.chrome_url_overrides.newtab).toBe("newtab.html");
  });
});
