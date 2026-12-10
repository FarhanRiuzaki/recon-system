import { expect, it } from "vitest";
import { spaceHref } from "./use-spaces";

it("spaceHref encodes the id", () => { expect(spaceHref("a/b", "members")).toBe("/spaces/a%2Fb/members"); });
