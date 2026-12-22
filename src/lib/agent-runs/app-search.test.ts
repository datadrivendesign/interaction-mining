import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  appSearchInputSchema,
  appTargetValue,
  escapeRegex,
  rankAppMatches,
} from "./app-search.ts";

describe("app search input", () => {
  it("accepts a trimmed query of at least two characters for a platform", () => {
    const r = appSearchInputSchema.safeParse({ query: "  sp ", os: "ios" });
    assert.equal(r.success, true);
    assert.equal(r.success && r.data.query, "sp");
  });

  it("rejects short or long queries and unknown platforms", () => {
    assert.equal(
      appSearchInputSchema.safeParse({ query: "s", os: "ios" }).success,
      false,
    );
    assert.equal(
      appSearchInputSchema.safeParse({ query: "x".repeat(101), os: "ios" })
        .success,
      false,
    );
    assert.equal(
      appSearchInputSchema.safeParse({ query: "spotify", os: "web" }).success,
      false,
    );
  });

  it("escapes regex characters so a query matches literally", () => {
    assert.equal(escapeRegex("c++ (beta)."), "c\\+\\+ \\(beta\\)\\.");
    assert.ok(new RegExp(escapeRegex("a.b"), "i").test("A.B"));
    assert.ok(!new RegExp(escapeRegex("a.b"), "i").test("axb"));
    assert.doesNotThrow(() => new RegExp(escapeRegex("(.*[")));
  });

  it("ranks name prefixes first, then name matches, then bundle id matches", () => {
    const ranked = rankAppMatches(
      [
        { name: "Music by Spotify fans", packageName: "a.b" },
        { name: "Zed", packageName: "com.spotify.zed" },
        { name: "Spotify", packageName: "com.spotify.client" },
      ],
      "spot",
    );
    assert.deepEqual(
      ranked.map((a) => a.name),
      ["Spotify", "Music by Spotify fans", "Zed"],
    );
  });
});

describe("the target a picked app fills in", () => {
  it("uses the bundle id or package name", () => {
    assert.equal(
      appTargetValue({ packageName: "com.spotify.client", os: "ios" }),
      "com.spotify.client",
    );
    assert.equal(
      appTargetValue({ packageName: "com.whatsapp", os: "android" }),
      "com.whatsapp",
    );
  });

  it("turns an iOS app stored under its numeric store id into a store link", () => {
    assert.equal(
      appTargetValue({ packageName: "324684580", os: "ios" }),
      "https://apps.apple.com/app/id324684580",
    );
  });
});
