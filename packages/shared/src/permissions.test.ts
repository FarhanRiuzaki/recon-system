import { describe, expect, it } from "vitest";
import { seesEveryFeed, sessionPermissions } from "./permissions";

describe("sessionPermissions: Import monitoring opens through a membership or import.view", () => {
  it("monitoring.view is added for a member whose role holds it and for import.view; a Users-page role alone never gives it", () => {
    expect([...sessionPermissions(["user.view"], true)]).toEqual(["user.view", "monitoring.view"]);
    expect([...sessionPermissions(["import.view"], false)]).toEqual(["import.view", "monitoring.view"]);
    expect([...sessionPermissions(["user.view", "monitoring.view"], false)]).toEqual(["user.view"]);
    expect([...sessionPermissions([], false)]).toEqual([]);
    expect(seesEveryFeed(sessionPermissions(["import.view"], false))).toBe(true);
    expect(seesEveryFeed(sessionPermissions([], true))).toBe(false);
  });
});
