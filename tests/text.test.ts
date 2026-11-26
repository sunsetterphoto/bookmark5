import { describe, expect, it } from "vitest";
import { bookmarkText, categoryText } from "../src/lib/classify/text";

describe("bookmarkText", () => {
  it("builds the e5 passage from title, host and path words", () => {
    expect(bookmarkText({ title: "Vite Guide", url: "https://vitejs.dev/guide/static-deploy.html" })).toBe(
      "passage: Vite Guide | vitejs.dev guide static deploy html",
    );
  });

  it("drops path words shorter than 3 chars and splits on / - _ .", () => {
    expect(bookmarkText({ title: "T", url: "https://example.org/a/de_en-wiki.x/Foo_Bar" })).toBe(
      "passage: T | example.org wiki Foo Bar",
    );
  });

  it("handles a bare host and empty title", () => {
    expect(bookmarkText({ title: "", url: "https://example.org/" })).toBe("passage:  | example.org ");
  });

  it("caps the text at 200 chars", () => {
    const text = bookmarkText({ title: "x".repeat(300), url: "https://example.org/" });
    expect(text).toHaveLength(200);
    expect(text.startsWith("passage: xxx")).toBe(true);
  });

  it("does not throw on odd urls", () => {
    expect(() => bookmarkText({ title: "js", url: "javascript:void(0)" })).not.toThrow();
    expect(bookmarkText({ title: "bad", url: "not a url" })).toBe("passage: bad |  ");
  });
});

describe("categoryText", () => {
  it("builds the e5 query", () => {
    expect(categoryText({ name: "KI", description: "Künstliche Intelligenz, LLMs" })).toBe(
      "query: KI. Künstliche Intelligenz, LLMs",
    );
  });
});
