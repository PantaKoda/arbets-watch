import { memoryHistory } from "@solidjs/router";
import { cleanup, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import taxonomy from "../scripts/occupation-taxonomy.json";
import data from "./templates.json";
import { MAX_KEYWORD, MAX_LIST_ITEMS, MAX_SEARCHES, SEARCH_CONCEPT_KEYS, addSearch, emptyProfile, emptySearch, isConceptId, normalizeProfile, profileProblems } from "./logic";
import { allLinks } from "./nav";
import { App } from "./routes";
import { TEMPLATES, TEMPLATE_GROUPS, addTemplates, templateSummary, tryTemplate } from "./templates";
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

  test("is one search each: occupations and words only, never places, hours or other shared rules", () => {
    for (const t of data.templates) {
      expect(Object.keys(t.search).every((k) => ["occupationFields", "occupationGroups", "title", "description"].includes(k)), t.id).toBe(true);
    }
  });

  test("names only real occupations, each with its label in the taxonomy snapshot of the same version", () => {
    expect(data.taxonomyVersion).toBe(taxonomy.taxonomyVersion);
    for (const t of TEMPLATES) {
      for (const key of SEARCH_CONCEPT_KEYS) {
        for (const c of t.search[key].concepts) {
          expect(isConceptId(c.id), `${t.id} ${c.id}`).toBe(true);
          expect(known.get(c.id), `${t.id} ${c.id}`).toBe(c.label);
        }
      }
      // Each narrows by occupation group; words only refine.
      expect(t.search.occupationGroups.mode, t.id).toBe("keepOnly");
      expect(t.search.occupationGroups.concepts.length, t.id).toBeGreaterThan(0);
    }
  });

  test("passes the same checks as an imported rules file, as a search, losing nothing on the way", () => {
    for (const raw of data.templates) {
      const profile = normalizeProfile({ schema: 2, places: { allSweden: true }, worktime: ["full", "part", "none"], searches: [{ id: raw.id, name: raw.name, ...raw.search }] });
      expect(profileProblems(profile), raw.id).toEqual([]);
      const search = profile.searches[0]!;
      expect(search.occupationGroups.concepts.length, raw.id).toBe(raw.search.occupationGroups.concepts.length);
      const words = [...search.title.require, ...search.title.exclude, ...search.description.require, ...search.description.exclude];
      const rawWords = [raw.search.title, raw.search.description].flatMap((w) => (w ? [...w.require, ...w.exclude] : []));
      expect(words, raw.id).toEqual(rawWords);
      for (const w of words) {
        expect(w, raw.id).toBe(w.trim().toLocaleLowerCase("sv"));
        expect(w.length, raw.id).toBeLessThanOrEqual(MAX_KEYWORD);
      }
      for (const list of [search.title.require, search.title.exclude, search.description.require]) {
        expect(list.length, raw.id).toBeLessThanOrEqual(MAX_LIST_ITEMS);
      }
    }
  });

  test("avoids words that hide inside unrelated words", () => {
    const words = TEMPLATES.flatMap((t) => [...t.search.title.require, ...t.search.description.require]);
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

describe("adding templates", () => {
  const mine = (): Profile => ({
    ...emptyProfile(),
    places: { allSweden: false, regions: ["r-ha"], municipalities: [] },
    worktime: ["full"],
    excludeEmployers: ["Bemanning AB"],
    dropIfDrivingLicenceRequired: true,
    employmentTypes: { mode: "exclude", concepts: [{ id: "abcd_efg_hij", label: "Behovsanställning" }] },
    searches: [{ ...emptySearch("my-search", "My search"), title: { require: ["utvecklare"], exclude: ["senior"] } }],
  });
  const python = TEMPLATES.find((t) => t.id === "python")!;
  const warehouse = TEMPLATES.find((t) => t.id === "warehouse")!;

  test("each template becomes a search of its own beside the person's, and the shared rules stay as they were", () => {
    const { profile, added } = addTemplates(mine(), [python, warehouse]);
    expect(added).toBe(2);
    expect(profile.searches.map((s) => [s.id, s.name])).toEqual([
      ["my-search", "My search"],
      ["python-developer", "Python developer"],
      ["warehouse-worker", "Warehouse worker"],
    ]);
    expect(profile.searches[0]).toEqual(mine().searches[0]);
    expect(profile.searches[1]).toMatchObject({ occupationGroups: python.search.occupationGroups, description: { require: ["python"] } });
    expect(profile.searches[2]!.description).toEqual({ require: [], exclude: [] }); // a warehouse ad needn't mention Python
    const { searches: _, ...shared } = profile;
    const { searches: __, ...before } = mine();
    expect(shared).toEqual(before);
    expect(profileProblems(profile)).toEqual([]);
  });

  test("adding one again adds a numbered copy, and nothing past the limit of searches", () => {
    const twice = addTemplates(addTemplates(emptyProfile(), [python]).profile, [python]).profile;
    expect(twice.searches.map((s) => s.name)).toEqual(["Python developer", "Python developer 2"]);

    let nearly = emptyProfile();
    for (let i = 0; i < MAX_SEARCHES - 1; i++) nearly = addSearch(nearly, emptySearch("s", `S${i}`));
    const { profile, added } = addTemplates(nearly, [python, warehouse]);
    expect(added).toBe(1);
    expect(profile.searches.length).toBe(MAX_SEARCHES);
  });

  test("Try it uses the person's shared rules with this one search", () => {
    const tried = tryTemplate(mine(), warehouse);
    expect(tried.searches).toEqual([warehouse.search]);
    expect(tried.places).toEqual(mine().places);
    expect(tried.excludeEmployers).toEqual(["Bemanning AB"]);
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
  days: 30, evaluated: 0, kept: 0, dropped: 0, duplicates: 0, perRule: [], wouldChange: 0, alreadyHandled: 0, awaitingDetails: 0,
  notYetCandidates: 0, keptSamples: [], droppedSamples: [], earlier: { ads: 0, kept: 0, perRule: [], droppedSamples: [] },
  total: { ads: 200, kept: 17, unsure: 0, dropped: 183, duplicates: 0, perRule: [], perSearch: [], factsUnknown: 0, textUnknown: 0, keptSamples: [] },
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

const pick = (name: string) => card(name).querySelector<HTMLInputElement>(".template-pick input")!.click();

test("ticking two unrelated templates adds both as searches in one go, beside the person's own, and goes to Preview", async () => {
  const saved: Profile = { ...emptyProfile(), worktime: ["full"], searches: [{ ...emptySearch("my-search", "My search"), title: { require: ["utvecklare"], exclude: [] } }] };
  const fetch = serve(saved, 3);
  const history = memoryHistory("/app/filters/templates");
  render(() => <App history={history} />);
  await until(() => expect(card("Warehouse worker")).toBeDefined());
  expect(document.querySelector(".choose-bar")).toBeNull();

  pick("Python developer");
  pick("Warehouse worker");
  await until(() => expect(document.querySelector(".choose-bar")?.textContent).toContain("2 templates chosen"));
  expect(card("Python developer").hasAttribute("data-picked")).toBe(true);
  button(document, "Add 2 as searches").click();

  await until(() => expect(history.get()).toBe("/app/filters/preview"));
  await until(() => expect(posted(fetch, "/api/pipeline/profile/preview").length).toBe(1));
  const sent = posted(fetch, "/api/pipeline/profile/preview")[0].profile as Profile;
  expect(sent.searches.map((s) => s.name)).toEqual(["My search", "Python developer", "Warehouse worker"]);
  expect(sent.searches[2]!.occupationGroups.concepts.map((c) => c.label)).toEqual(["Lager- och terminalpersonal", "Truckförare"]);
  expect(sent.searches[2]!.description.require).toEqual([]);
  expect(sent.worktime).toEqual(["full"]);
  expect(sessionStorage.getItem("arbetswatch.rulesDraft")).toContain("kLyY_rwr_aJr");
});

test("Try it previews one template as the only search, with the person's shared rules, without loading anything", async () => {
  const saved: Profile = { ...emptyProfile(), worktime: ["full"], searches: [{ ...emptySearch("my-search", "My search"), title: { require: ["utvecklare"], exclude: [] } }] };
  const fetch = serve(saved, 4); // a version of its own: the draft of the test before is about version 3
  const history = memoryHistory("/app/filters/templates");
  render(() => <App history={history} />);
  await until(() => expect(card("Python developer")).toBeDefined());

  // With no recent ads it says so rather than "0 of 0"; with some unknown details it gives a range.
  preview.total.ads = 0;
  button(card("Cleaner"), "Try it").click();
  await until(() => expect(card("Cleaner").querySelector(".template-trial")?.textContent).toContain("no ads from the last 30 days to try it on"));
  preview.total.ads = 200;
  preview.total.unsure = 5;
  button(card("Python developer"), "Try it").click();
  await until(() => expect(card("Python developer").querySelector(".template-trial")?.textContent).toContain("keep 12 to 17 of the 200 ads"));
  const tried = posted(fetch, "/api/pipeline/profile/preview")[1].profile as Profile;
  expect(tried.worktime).toEqual(["full"]);
  expect(tried.searches.map((s) => s.name)).toEqual(["Python developer"]);
  expect(history.get()).toBe("/app/filters/templates");
  expect(document.querySelector(".unsaved-bar")).toBeNull();
  preview.total.unsure = 0;
});
