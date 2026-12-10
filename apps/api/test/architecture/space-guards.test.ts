// The space guards and the web read the same names (DEC-071): every `{ space: … }` guard in a controller names
// ANY_MEMBER (any member reads) or one SPACE_ACTION entry (a space permission of the catalog, set on the Roles page),
// never a literal, and every SPACE_ACTION entry guards at least one route or is checked in a handler named in
// IN_HANDLER. The web asks `mayDo(can, <the same key>)`, so the screen and the API can't drift.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SPACE_ACTION } from "@starterkit/shared/spaces";

const SRC = path.join(import.meta.dir, "../../src");
type File = { file: string; src: string };

/** Actions no route is guarded by: a handler decides them on the data it reads (`mayDo(ctx.space.can, "<key>")`), each with where. */
const IN_HANDLER: Record<string, string> = {
  viewPostingPayload: "engine/break-resolve.ts: a break's answer carries the posting payload only for a holder",
  viewLookupServers: "sources/service.ts: a source lookup's answer names its server only for a holder",
  viewMonitoring: "auth/sessions.ts: Import monitoring is a page outside a space; a role in any space that holds it gives the session monitoring.view",
};

/** Each `space:` value of a guard: ANY_MEMBER or SPACE_ACTION.<a known key>; and each key used at least once (a route, or `inHandler`). */
export function spaceGuardViolations(files: readonly File[], keys: readonly string[] = Object.keys(SPACE_ACTION), inHandler: readonly string[] = Object.keys(IN_HANDLER)): string[] {
  const out: string[] = [];
  const used = new Set<string>();
  for (const { file, src } of files) {
    for (const m of src.matchAll(/guard:\s*\{\s*space:\s*([^,}]+?)\s*[,}]/g)) {
      const v = m[1]!;
      const key = /^SPACE_ACTION\.(\w+)$/.exec(v)?.[1];
      if (key && keys.includes(key)) used.add(key);
      else if (v !== "ANY_MEMBER") out.push(`${file}: guard { space: ${v} } names neither ANY_MEMBER nor a SPACE_ACTION entry`);
    }
  }
  for (const k of keys) if (!used.has(k) && !inHandler.includes(k)) out.push(`SPACE_ACTION.${k} guards no route`);
  for (const k of inHandler) if (used.has(k) || !keys.includes(k)) out.push(`IN_HANDLER.${k} is stale: it guards a route now, or is no SPACE_ACTION key`);
  return out;
}

const controllers = (): File[] =>
  [...new Bun.Glob("modules/*/controller.ts").scanSync(SRC)].sort().map((file) => ({ file, src: readFileSync(path.join(SRC, file), "utf8") }));

describe("space guards read the shared space permissions (screen and API can't drift)", () => {
  it("every { space } guard is ANY_MEMBER or a SPACE_ACTION entry, and every entry guards a route or is named in IN_HANDLER", () => {
    expect(spaceGuardViolations(controllers())).toEqual([]);
  });

  it("an action decided in a handler is really checked there", () => {
    const src = [...new Bun.Glob("modules/*/*.ts").scanSync(SRC)].map((f) => readFileSync(path.join(SRC, f), "utf8")).join("\n");
    for (const k of Object.keys(IN_HANDLER)) expect(src.includes(`"${k}")`) || src.includes(`SPACE_ACTION.${k})`), k).toBe(true);
  });

  it("fixture: a literal role list, a role constant, an unknown key, a spread, an unused key and a stale in-handler entry each fail", () => {
    const f = (src: string): File[] => [{ file: "modules/x/controller.ts", src }];
    expect(spaceGuardViolations(f(`.post("/a", h, { guard: { space: SPACE_ACTION.work } }).get("/b", h, { guard: { space: ANY_MEMBER, or: "space.view" } })`), ["work"], [])).toEqual([]);
    expect(spaceGuardViolations(f(`.post("/a", h, { guard: { space: ["operator"] } })`), [], [])).toEqual([
      `modules/x/controller.ts: guard { space: ["operator"] } names neither ANY_MEMBER nor a SPACE_ACTION entry`,
    ]);
    expect(spaceGuardViolations(f(`.get("/a", h, { guard: { space: SPACE_ROLES } })`), [], [])).toHaveLength(1);
    expect(spaceGuardViolations(f(`.post("/a", h, { guard: { space: SPACE_ACTION.nope } })`), [], [])).toHaveLength(1);
    expect(spaceGuardViolations(f(`.post("/a", h, { guard: { space: [...MAKERS, "config_checker"] } })`), [], [])).toHaveLength(1);
    expect(spaceGuardViolations(f(`.post("/a", h, { guard: { space: SPACE_ACTION.work } })`), ["work", "idle"], [])).toEqual(["SPACE_ACTION.idle guards no route"]);
    expect(spaceGuardViolations(f(`.post("/a", h, { guard: { space: SPACE_ACTION.work } })`), ["work", "idle"], ["idle"])).toEqual([]);
    expect(spaceGuardViolations(f(`.post("/a", h, { guard: { space: SPACE_ACTION.work } })`), ["work"], ["work", "gone"])).toHaveLength(2);
  });
});
