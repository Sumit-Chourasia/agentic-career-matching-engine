import { describe, expect, it } from "vitest";

import { DEFAULT_API_BASE_URL, resolveApiBaseUrl } from "./config";

describe("resolveApiBaseUrl", () => {
  it("uses the default, or a full URL without trailing slashes", () => {
    expect(resolveApiBaseUrl("")).toBe(DEFAULT_API_BASE_URL);
    expect(resolveApiBaseUrl("https://api.example.com/")).toBe("https://api.example.com");
  });

  it("resolves a path against this site", () => {
    expect(resolveApiBaseUrl("/api")).toBe(`${window.location.origin}/api`);
    expect(resolveApiBaseUrl("/api/")).toBe(`${window.location.origin}/api`);
  });

  it("refuses anything else", () => {
    for (const bad of ["//evil.example", "ftp://x", "api", "/api?x=1"]) expect(() => resolveApiBaseUrl(bad)).toThrow(/VITE_API_BASE_URL/);
  });
});
