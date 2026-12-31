/**
 * isDefaultRegistry: true only for a URL whose origin (scheme, host and
 * port) is the origin of DEFAULT_REGISTRY_URL.
 */
import { describe, it, expect } from "vitest";
import { DEFAULT_REGISTRY_URL, isDefaultRegistry } from "./registry-url.js";

describe("isDefaultRegistry", () => {
  it("has https://api.oa2a.org as the default registry", () => {
    expect(DEFAULT_REGISTRY_URL).toBe("https://api.oa2a.org");
  });

  it.each([
    ["the default URL", "https://api.oa2a.org"],
    ["the default URL with a trailing slash", "https://api.oa2a.org/"],
    ["the default host in upper case", "https://API.OA2A.ORG"],
    ["the default host in mixed case, with a trailing slash", "https://Api.Oa2a.Org/"],
    ["the scheme in upper case", "HTTPS://api.oa2a.org"],
    ["the default URL with the port https uses", "https://api.oa2a.org:443"],
  ])("is true for %s: %s", (_what, value) => {
    expect(isDefaultRegistry(value)).toBe(true);
  });

  it.each([
    ["an empty string", ""],
    ["a value that is not a URL", "not a url"],
    ["the default host without a scheme", "api.oa2a.org"],
    ["http with the default host", "http://api.oa2a.org"],
    ["the default host with another port", "https://api.oa2a.org:8443"],
    ["http with the default host and the https port", "http://api.oa2a.org:443"],
    ["a sub-domain of the default host", "https://mirror.api.oa2a.org"],
    ["a host that ends with the default host's name", "https://notapi.oa2a.org"],
    ["a host that ends with the default host's name after a hyphen", "https://my-api.oa2a.org"],
    ["a host that starts with the default host's name", "https://api.oa2a.org.example.com"],
    ["a host that contains the default host's name", "https://x.api.oa2a.org.example.com"],
    ["the default host's name in the path of another host", "https://example.com/api.oa2a.org"],
    ["the default host's name as the user name of another host", "https://api.oa2a.org@example.com"],
    ["the parent domain", "https://oa2a.org"],
    ["a loopback address", "http://127.0.0.1:8080"],
    ["localhost", "http://localhost:8080"],
    ["another scheme with the default host", "ftp://api.oa2a.org"],
  ])("is false for %s: %s", (_what, value) => {
    expect(isDefaultRegistry(value)).toBe(false);
  });
});
