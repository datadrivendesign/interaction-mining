import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  captureTraceEnabled,
  emailIsAllowed,
  parseAllowedEmails,
} from "./lab-access.ts";

describe("captureTraceEnabled", () => {
  it("is on only for the value true", () => {
    assert.equal(captureTraceEnabled("true"), true);
    assert.equal(captureTraceEnabled(" TRUE "), true);
    assert.equal(captureTraceEnabled(undefined), false);
    assert.equal(captureTraceEnabled(""), false);
    assert.equal(captureTraceEnabled("false"), false);
    assert.equal(captureTraceEnabled("1"), false);
  });
});

describe("parseAllowedEmails", () => {
  it("is empty when unset or blank", () => {
    assert.equal(parseAllowedEmails(undefined).size, 0);
    assert.equal(parseAllowedEmails("").size, 0);
    assert.equal(parseAllowedEmails(" , ,").size, 0);
  });

  it("trims and lowercases each address", () => {
    assert.deepEqual(
      [...parseAllowedEmails(" A@Lab.edu ,b@lab.edu,")],
      ["a@lab.edu", "b@lab.edu"],
    );
  });
});

describe("emailIsAllowed", () => {
  const list = "a@lab.edu, B@lab.edu";

  it("matches regardless of case and spaces", () => {
    assert.equal(emailIsAllowed("a@lab.edu", list), true);
    assert.equal(emailIsAllowed(" b@LAB.edu ", list), true);
  });

  it("refuses an address not on the list", () => {
    assert.equal(emailIsAllowed("c@lab.edu", list), false);
  });

  it("refuses everyone when the list is unset", () => {
    assert.equal(emailIsAllowed("a@lab.edu", undefined), false);
  });

  it("refuses a missing or empty email", () => {
    assert.equal(emailIsAllowed(null, list), false);
    assert.equal(emailIsAllowed(undefined, list), false);
    assert.equal(emailIsAllowed("", list), false);
  });

  it("does not match on a substring", () => {
    assert.equal(emailIsAllowed("xa@lab.edu", list), false);
    assert.equal(emailIsAllowed("a@lab.ed", list), false);
  });
});
