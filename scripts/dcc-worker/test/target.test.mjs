import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyTarget } from "../target.mjs";

test("classifyTarget: a public http(s) URL is a web target", () => {
  assert.deepEqual(classifyTarget("https://example.com/pricing"), {
    kind: "web",
    input: "https://example.com/pricing",
    url: "https://example.com/pricing",
  });
  assert.equal(classifyTarget("  http://example.org ")?.kind, "web");
});

test("classifyTarget: a bare bundle id is an iOS target", () => {
  assert.deepEqual(classifyTarget("com.spotify.client"), {
    kind: "ios",
    input: "com.spotify.client",
    bundleId: "com.spotify.client",
  });
  assert.equal(
    classifyTarget("com.ubercab.UberClient")?.bundleId,
    "com.ubercab.UberClient",
  );
  assert.equal(classifyTarget("org.wikimedia.wikipedia-ios")?.kind, "ios");
});

test("classifyTarget: an App Store link is an iOS target by track id", () => {
  const t = classifyTarget(
    "https://apps.apple.com/us/app/spotify-music-and-podcasts/id324684580",
  );
  assert.equal(t?.kind, "ios");
  assert.equal(t?.trackId, 324684580);
  assert.equal(
    classifyTarget("https://apps.apple.com/app/id368677368?mt=8")?.trackId,
    368677368,
  );
  assert.equal(classifyTarget("https://apps.apple.com/us/app/spotify"), null);
});

test("classifyTarget: store listings, private hosts, other schemes and junk are not dispatchable", () => {
  assert.equal(
    classifyTarget(
      "https://play.google.com/store/apps/details?id=com.whatsapp",
    ),
    null,
  );
  assert.equal(classifyTarget("http://localhost:3000"), null);
  assert.equal(classifyTarget("http://192.168.1.5/admin"), null);
  assert.equal(classifyTarget("ftp://example.com"), null);
  assert.equal(classifyTarget("ios:com.spotify.client"), null);
  assert.equal(classifyTarget("spotify"), null);
  assert.equal(classifyTarget("find pricing"), null);
  assert.equal(classifyTarget(""), null);
  assert.equal(classifyTarget(undefined), null);
});
