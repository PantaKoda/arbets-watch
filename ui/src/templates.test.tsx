import { memoryHistory } from "@solidjs/router";
import { cleanup, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import taxonomy from "../scripts/occupation-taxonomy.json";
import data from "./templates.json";
import { CONCEPT_RULE_KEYS, MAX_KEYWORD, MAX_LIST_ITEMS, emptyProfile, isConceptId, normalizeProfile, profileProblems } from "./logic";
import { allLinks } from "./nav";
import { App } from "./routes";
import { TEMPLATES, TEMPLATE_GROUPS, applyTemplate, hasOwnWordOrOccupationRules, templateSummary } from "./templates";
import type { Preview, Profile, Status } from "./types";

afterEach(() => {
  cleanup();
  flush();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("the template data", () => {
  const known = new Map<string, string>();
  for (const field of taxonomy.fields) {
    known.set(field.id, field.label);
    for (const group of field.groups) known.set(group.id, group.label);
  }

  test("covers the three groups with 14 to 20 templates, each with an id, a name, what it keeps and what it leaves out", () => {
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(14);
    expect(TEMPLATES.length).toBeLessThanOrEqual(20);
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
    expect(TEMPLATE_GROUPS.map((g) => g.id)).toEqual(["it", "industry", "service"]);
    for (const g of TEMPLATE_GROUPS) expect(TEMPLATES.filter((t) => t.group === g.id).length, g.id).toBeGreaterThanOrEqual(4);
    for (const t of TEMPLATES) {
      expect(TEMPLATE_GROUPS.some((g) => g.id === t.group), t.id).toBe(true);
      for (const text of [t.name, t.keeps, t.leavesOut]) expect(text.trim().length, t.id).toBeGreaterThan(0);
    }
  });

  test("never sets places or working hours", () => {
    for (const t of data.templates) {
      expect(Object.keys(t.rules), t.id).not.toContain("places");
      expect(Object.keys(t.rules), t.id).not.toContain("worktime");
    }
  });

  test("names only real occupations, each with its label in the taxonomy snapshot of the same version", () => {
    expect(data.taxonomyVersion).toBe(taxonomy.taxonomyVersion);
    for (const t of TEMPLATES) {
      for (const key of CONCEPT_RULE_KEYS) {
        for (const c of t.rules[key].concepts) {
          expect(isConceptId(c.id), `${t.id} ${c.id}`).toBe(true);
          expect(known.get(c.id), `${t.id} ${c.id}`).toBe(c.label);
        }
      }
      // Each narrows by occupation group; words only refine.
      expect(t.rules.occupationGroups.mode, t.id).toBe("keepOnly");
      expect(t.rules.occupationGroups.concepts.length, t.id).toBeGreaterThan(0);
    }
  });

  test("passes the same checks as an imported rules file once places and hours are added, losing nothing on the way", () => {
    for (const raw of data.templates) {
      const withPlaces = normalizeProfile({ ...raw.rules, places: { allSweden: true }, worktime: ["full", "part", "none"] });
      expect(profileProblems(withPlaces), raw.id).toEqual([]);
      expect(withPlaces.occupationGroups.concepts.length, raw.id).toBe(raw.rules.occupationGroups.concepts.length);
      const words = [...withPlaces.title.require, ...withPlaces.title.exclude, ...withPlaces.description.require, ...withPlaces.description.exclude];
      const rawWords = [raw.rules.title, raw.rules.description].flatMap((w) => (w ? [...w.require, ...w.exclude] : []));
      expect(words, raw.id).toEqual(rawWords);
      for (const w of words) {
        expect(w, raw.id).toBe(w.trim().toLocaleLowerCase("sv"));
        expect(w.length, raw.id).toBeLessThanOrEqual(MAX_KEYWORD);
      }
      for (const list of [withPlaces.title.require, withPlaces.title.exclude, withPlaces.description.require]) {
        expect(list.length, raw.id).toBeLessThanOrEqual(MAX_LIST_ITEMS);
      }
    }
  });

  test("avoids words that hide inside unrelated words", () => {
    const words = TEMPLATES.flatMap((t) => [...t.rules.title.require, ...t.rules.description.require]);
    // “java” would also match JavaScript, a bare “nät” näthandel, a bare “lager” lagerchef, “städ” is better as an occupation.
    for (const trap of ["java", "nät", "lager", "städ", "data", "ai", "it"]) expect(words, trap).not.toContain(trap);
  });

  test("each card spells out its rules", () => {
    const python = TEMPLATES.find((t) => t.id === "python")!;
    expect(templateSummary(python)).toEqual([
      "Occupation groups: only Mjukvaru- och systemutvecklare m.fl., Systemanalytiker och IT-arkitekter m.fl., Systemtestare och testledare, Övriga IT-specialister",
      "Text contains one of: “python”",
    ]);
    const warehouse = TEMPLATES.find((t) => t.id === "warehouse")!;
    expect(templateSummary(warehouse)).toContain("Title must not contain: “chef”, “arbetsledare”, “teamledare”, “team leader”");
  });
});

describe("loading a template", () => {
  const mine = (): Profile => ({
    ...emptyProfile(),
    places: { allSweden: false, regions: ["r-ha"], municipalities: [] },
    worktime: ["full"],
    excludeEmployers: ["Bemanning AB"],
    dropIfDrivingLicenceRequired: true,
    employmentTypes: { mode: "exclude", concepts: [{ id: "abcd_efg_hij", label: "Behovsanställning" }] },
    title: { require: ["utvecklare"], exclude: ["senior"] },
    occupationGroups: { mode: "keepOnly", concepts: [{ id: "UXKZ_3zZ_ipB", label: "Systemanalytiker och IT-arkitekter m.fl." }] },
  });
  const python = TEMPLATES.find((t) => t.id === "python")!;

  test("replace swaps occupations and words, and keeps places, hours, employers, requirements and employment types", () => {
    const next = applyTemplate(mine(), python, "replace");
    expect(next.occupationGroups).toEqual(python.rules.occupationGroups);
    expect(next.title).toEqual({ require: [], exclude: [] });
    expect(next.description.require).toEqual(["python"]);
    const { places, worktime, excludeEmployers, dropIfDrivingLicenceRequired, employmentTypes, repost } = mine();
    expect(next).toMatchObject({ places, worktime, excludeEmployers, dropIfDrivingLicenceRequired, employmentTypes, repost });
  });

  test("add combines the lists without repeats", () => {
    const next = applyTemplate(mine(), python, "add");
    expect(next.title).toEqual({ require: ["utvecklare"], exclude: ["senior"] });
    expect(next.description.require).toEqual(["python"]);
    expect(next.occupationGroups.mode).toBe("keepOnly");
    expect(next.occupationGroups.concepts.map((c) => c.id)).toEqual(["UXKZ_3zZ_ipB", "DJh5_yyF_hEM", "D9SL_mtn_vGM", "UxT1_tPF_Kbg"]);
    expect(next.places).toEqual(mine().places);
  });

  test("add takes the template's occupation rule when the person's is in the other mode", () => {
    const dropping = { ...mine(), occupationGroups: { mode: "exclude" as const, concepts: [{ id: "Z6TY_xDf_Yup", label: "Städare" }] } };
    expect(applyTemplate(dropping, python, "add").occupationGroups).toEqual(python.rules.occupationGroups);
  });

  test("asks first only when the person already has word or occupation rules", () => {
    expect(hasOwnWordOrOccupationRules(emptyProfile())).toBe(false);
    expect(hasOwnWordOrOccupationRules({ ...emptyProfile(), excludeEmployers: ["X"], dropIfExperienceRequired: true })).toBe(false);
    expect(hasOwnWordOrOccupationRules({ ...emptyProfile(), description: { require: [], exclude: ["körkort"] } })).toBe(true);
    expect(hasOwnWordOrOccupationRules(mine())).toBe(true);
  });
});

// ---- The page ---------------------------------------------------------------------------------------------------

const until = (check: () => void) =>
  vi.waitFor(async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
      flush();
    }
    check();
  });

const status = {
  tabs: { review: 0, progress: 0, applied: 0, rejected: 0, hidden: 0, filtered: 0 },
  followUps: 0,
  checkDue: false,
  profileVersion: 0,
  lowDisk: false,
  workers: {},
} as unknown as Status;

const preview = {
  days: 30, evaluated: 200, kept: 17, dropped: 183, duplicates: 0, perRule: [], wouldChange: 0, alreadyHandled: 0, awaitingDetails: 4,
  notYetCandidates: 0, keptSamples: [], droppedSamples: [], earlier: { ads: 0, kept: 0, perRule: [], droppedSamples: [] },
} as unknown as Preview;

function serve(saved: Profile, version = 0) {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/pipeline/status") return json({ ...status, profileVersion: version });
    if (url === "/api/places") return json([{ id: "r-ha", label: "Hallands län", municipalities: [] }]);
    if (url === "/api/pipeline/profile" && init?.method === "GET") return json({ version, profile: saved, rules: [] });
    if (url === "/api/pipeline/profile/preview") return json(preview);
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const posted = (fetch: ReturnType<typeof serve>, url: string) =>
  fetch.mock.calls.filter(([u, init]) => u === url && init?.method === "POST").map(([, init]) => JSON.parse(String(init!.body)));

const card = (name: string) => [...document.querySelectorAll<HTMLElement>(".template-card")].find((c) => c.querySelector("h3")?.textContent === name)!;
const button = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text)!;

test("the page has its own address in the Filters menu, and the overview, the first-run notice and the guide link to it", async () => {
  expect(allLinks().map((l) => l.href)).toContain("/app/filters/templates");

  serve(emptyProfile());
  const history = memoryHistory("/app/filters");
  render(() => <App history={history} />);
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Filters"));
  const links = [...document.querySelectorAll('main a[href="/app/filters/templates"]')].map((a) => (a.closest(".callout") ? "notice" : "page"));
  expect(links.sort()).toEqual(["notice", "page"]);

  history.set({ value: "/app/help" });
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("How it works"));
  expect(document.querySelector('#change a[href="/app/filters/templates"]')).not.toBeNull();
  expect(document.getElementById("change")?.textContent).toContain("examples to adapt");
});

test("cards are grouped, say what they keep and leave out, and the page says places and hours are not changed", async () => {
  serve(emptyProfile());
  render(() => <App history={memoryHistory("/app/filters/templates")} />);
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Templates"));

  expect([...document.querySelectorAll(".template-group > h2")].map((h) => h.textContent)).toEqual(TEMPLATE_GROUPS.map((g) => g.label));
  expect(document.querySelectorAll(".template-card").length).toBe(TEMPLATES.length);
  expect(document.querySelector("main")!.textContent).toContain("never changes your places, working hours");
  const cleaner = card("Cleaner");
  expect(cleaner.textContent).toContain("Occupation groups: only Städare");
  expect(cleaner.textContent).toContain("Leaves out:");
});

test("with no word or occupation rules, Use loads the template as unsaved changes and goes to Preview", async () => {
  const fetch = serve(emptyProfile());
  const history = memoryHistory("/app/filters/templates");
  render(() => <App history={history} />);
  await until(() => expect(card("Warehouse worker")).toBeDefined());

  button(card("Warehouse worker"), "Use this template").click();
  await until(() => expect(history.get()).toBe("/app/filters/preview"));
  await until(() => expect(posted(fetch, "/api/pipeline/profile/preview").length).toBe(1));
  const sent = posted(fetch, "/api/pipeline/profile/preview")[0].profile as Profile;
  expect(sent.occupationGroups.concepts.map((c) => c.label)).toEqual(["Lager- och terminalpersonal", "Truckförare"]);
  expect(sent.places).toEqual(emptyProfile().places);
  expect(document.querySelector(".unsaved-bar")).toBeNull(); // the Preview page shows its own save step instead
  expect(sessionStorage.getItem("arbetswatch.rulesDraft")).toContain("kLyY_rwr_aJr");
});

test("with rules of their own the person chooses: Add combines, and Try it previews without loading anything", async () => {
  const saved: Profile = { ...emptyProfile(), worktime: ["full"], title: { require: ["utvecklare"], exclude: [] } };
  const fetch = serve(saved, 3);
  const history = memoryHistory("/app/filters/templates");
  render(() => <App history={history} />);
  await until(() => expect(card("Python developer")).toBeDefined());

  // Try it: the template with the person's places and hours, sent to preview; the draft is untouched. With no recent
  // ads it says so rather than "0 of 0".
  preview.evaluated = 0;
  button(card("Cleaner"), "Try it").click();
  await until(() => expect(card("Cleaner").querySelector(".template-trial")?.textContent).toContain("no ads from the last 30 days to try it on"));
  preview.evaluated = 200;
  button(card("Python developer"), "Try it").click();
  await until(() => expect(card("Python developer").querySelector(".template-trial")?.textContent).toContain("keep 17 of the 200 ads"));
  const tried = posted(fetch, "/api/pipeline/profile/preview")[1].profile as Profile;
  expect(tried.worktime).toEqual(["full"]);
  expect(tried.title.require).toEqual([]);
  expect(tried.description.require).toEqual(["python"]);
  expect(history.get()).toBe("/app/filters/templates");
  expect(document.querySelector(".unsaved-bar")).toBeNull();

  button(card("Python developer"), "Use this template…").click();
  await until(() => expect(document.querySelector(".dialog-title")?.textContent).toBe("You already have word or occupation rules"));
  button(document, "Add to them").click();
  await until(() => expect(history.get()).toBe("/app/filters/preview"));
  await until(() => expect(posted(fetch, "/api/pipeline/profile/preview").length).toBe(3));
  const added = posted(fetch, "/api/pipeline/profile/preview")[2].profile as Profile;
  expect(added.title.require).toEqual(["utvecklare"]);
  expect(added.description.require).toEqual(["python"]);
  expect(added.occupationGroups.concepts.length).toBe(4);
});
