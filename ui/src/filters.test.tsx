import { memoryHistory } from "@solidjs/router";
import { cleanup, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { emptyProfile } from "./logic";
import { App } from "./routes";
import type { Preview, Status } from "./types";

afterEach(() => {
  cleanup();
  flush();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
    flush();
  }
};

const until = (check: () => void) =>
  vi.waitFor(async () => {
    await settle();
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

const preview: Preview = {
  days: 30, evaluated: 120, kept: 40, dropped: 80, duplicates: 3, perRule: [{ rule: "worktime", name: "Working hours", count: 80 }],
  wouldChange: 12, alreadyHandled: 0, awaitingDetails: 0, notYetCandidates: 5, keptSamples: [], droppedSamples: [],
  earlier: { ads: 0, kept: 0, perRule: [], droppedSamples: [] },
  total: {
    ads: 300, kept: 40, unsure: 0, dropped: 257, duplicates: 3, perRule: [{ rule: "worktime", name: "Working hours", count: 257 }], perSearch: [],
    factsUnknown: 0, textUnknown: 0, keptSamples: [],
  },
} as unknown as Preview;

const regions = [{ id: "r-ha", label: "Hallands län", municipalities: [{ id: "m-hst", label: "Halmstad" }] }];

function serve(saved = emptyProfile(), version = 0) {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/pipeline/status") return json(status);
    if (url === "/api/places") return json(regions);
    if (url === "/api/pipeline/profile" && init?.method === "GET") return json({ version, profile: saved, rules: [] });
    if (url === "/api/pipeline/profile/preview") return json(preview);
    if (url === "/api/pipeline/profile") return json({ version: 1 });
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const bodyOf = (fetch: ReturnType<typeof serve>, url: string) => {
  const call = fetch.mock.calls.findLast(([u, init]) => u === url && init?.method === "POST");
  return call ? JSON.parse(String(call[1]!.body)) : undefined;
};

const checkbox = (label: string) =>
  [...document.querySelectorAll<HTMLLabelElement>("label.option-card")].find((l) => l.textContent?.includes(label))!.querySelector("input")!;

test("a rule page edits the draft; the unsaved bar leads to a preview of exactly that draft, then to saving it", async () => {
  const fetch = serve();
  const history = memoryHistory("/app/filters/hours");
  render(() => <App history={history} />);
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Working hours"));
  // No rules saved yet: the Filters pages say so (the banner is on the overview); nothing unsaved yet.
  expect(document.querySelector(".unsaved-bar")).toBeNull();

  checkbox("Part time").click();
  checkbox("Not given").click();
  await until(() => expect(document.querySelector(".unsaved-bar")?.textContent).toContain("1 part of the rules changed"));

  // The overview shows the inline Working hours section marked as changed; the draft survives moving between pages.
  history.set({ value: "/app/filters" });
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Filters"));
  const hoursHeading = [...document.querySelectorAll("section.panel")].find((s) => s.querySelector("h2")?.textContent?.includes("Working hours"))!;
  expect(hoursHeading.textContent).toContain("Changed");
  expect(hoursHeading.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  expect(document.body.textContent).toContain("No filters saved yet");
  // Both the page and the first-run notice lead to the guide's filters section.
  const guide = [...document.querySelectorAll('a[href="/app/help#filters"]')].map((a) => (a.closest(".callout") ? "notice" : "page"));
  expect(guide.sort()).toEqual(["notice", "page"]);

  document.querySelector<HTMLAnchorElement>('.unsaved-bar a[href="/app/filters/preview"]')!.click();
  await until(() => expect(history.get()).toBe("/app/filters/preview"));
  await until(() => expect(bodyOf(fetch, "/api/pipeline/profile/preview")?.profile.worktime).toEqual(["full"]));
  await until(() => expect(document.querySelector(".stat-value")?.textContent).toBe("40"));

  // Saving brings in the previewed period unless switched off; switched off, it only saves and returns to the filters.
  expect(document.querySelector(".field-hint")?.textContent).toContain("This brings about 40 ads into To review");
  const bring = document.querySelector<HTMLInputElement>(".bring-in-choice input[type=checkbox]")!;
  expect(bring.checked).toBe(true);
  bring.click();
  await until(() => expect(document.body.textContent).toContain("Saved filters decide only ads published from now on"));
  const save = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Save these filters"))!;
  expect(save.disabled).toBe(false);
  save.click();
  await until(() => expect(bodyOf(fetch, "/api/pipeline/profile")).toMatchObject({ baseVersion: 0, profile: { worktime: ["full"] } }));
  expect(bodyOf(fetch, "/api/pipeline/profile").bringInDays).toBeUndefined();
  await until(() => expect(history.get()).toBe("/app/filters"));
  expect(sessionStorage.getItem("arbetswatch.rulesDraft")).toBeNull();
});

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text)!;

test("searches: a new one has its own address and pages; the preview counts each search and says what isn't known", async () => {
  const fetch = serve({ ...emptyProfile(), worktime: ["full"] }, 2);
  const history = memoryHistory("/app/filters");
  render(() => <App history={history} />);
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Filters"));
  expect(document.querySelector('[aria-label="Shared rules"]')?.textContent).toContain("Employment type and duration");
  expect(document.body.textContent).toContain("Any job in your places & hours");

  button("New empty search").click();
  await until(() => expect(history.get()).toBe("/app/filters/searches/new-search"));
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("New search"));
  const name = document.querySelector<HTMLInputElement>('input[maxlength="60"]')!;
  name.value = "Warehouse";
  name.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Warehouse"));

  // Its title words page: the address stays the search's own ID, whatever its name.
  history.set({ value: "/app/filters/searches/new-search/title" });
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Title words"));
  expect(document.querySelector(".eyebrow")?.textContent).toBe("Search: Warehouse");
  const require = document.querySelector<HTMLTextAreaElement>("textarea")!;
  require.value = "lager\nterminal";
  require.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await until(() => expect(document.querySelector(".unsaved-bar")?.textContent).toContain("1 part of the rules changed"));

  // An address from before searches leads to the one search's page.
  history.set({ value: "/app/filters/description" });
  await until(() => expect(history.get()).toBe("/app/filters/searches/new-search/description"));
  history.set({ value: "/app/filters/searches/gone" });
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("No such search"));

  preview.total = {
    ...preview.total, kept: 52, unsure: 6, factsUnknown: 9, textUnknown: 0,
    perSearch: [{ id: "new-search", name: "Warehouse", kept: 52 }],
  };
  history.set({ value: "/app/filters/preview" });
  await until(() => expect(bodyOf(fetch, "/api/pipeline/profile/preview")?.profile.searches).toEqual([
    {
      id: "new-search", name: "Warehouse", title: { require: ["lager", "terminal"], exclude: [] }, description: { require: [], exclude: [] },
      occupationFields: { mode: "off", concepts: [] }, occupationGroups: { mode: "off", concepts: [] },
    },
  ]));
  await until(() => expect(document.querySelector(".stat-value")?.textContent).toBe("46–52"));
  const main = document.querySelector("main")!.textContent!;
  expect(main).toContain("Search: WarehouseNew");
  expect(main).toContain("Kept by each search");
  expect(main).toContain("Occupation and employment are not known yet for 9 ads");
  expect(main).toContain("So 6 of the kept ads pass only for now");
});

test("one-page Filters lets you quick-add a search and save directly without going through Preview, with optional rules collapsed", async () => {
  const fetch = serve({ ...emptyProfile(), worktime: ["full"] }, 1);
  const history = memoryHistory("/app/filters");
  render(() => <App history={history} />);
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Filters"));

  // Optional & advanced rules start collapsed so soft rules aren't in the way.
  const advanced = document.querySelector<HTMLDetailsElement>("details.panel-disclosure")!;
  expect(advanced.open).toBe(false);

  // Quick-add a job search directly on the Filters page.
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Quick add a job search"]')!;
  input.value = "Python";
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await until(() => expect(button("Add").disabled).toBe(false));
  button("Add").click();
  await until(() => expect(document.querySelector(".unsaved-bar")).not.toBeNull());

  // Save directly without visiting Preview.
  button("Save and show ads").click();
  await until(() => expect(bodyOf(fetch, "/api/pipeline/profile")).toMatchObject({
    baseVersion: 1,
    bringInDays: 30,
    profile: { searches: [{ name: "Python", title: { require: ["python"], exclude: [] } }] },
  }));
  await until(() => expect(history.get()).toBe("/app/review"));
});

test("Rating preferences shows one primary box by default and collapses extra fields unless filled", async () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/pipeline/status") return json({ ...status, profileVersion: 1 });
    if (url === "/api/pipeline/preferences" && init?.method === "GET") {
      return json({ version: 1, wants: "Python backend", avoids: "", dealBreakers: "", maxLength: 4000 });
    }
    if (url === "/api/pipeline/preferences" && init?.method === "POST") return json({ version: 2 });
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);

  const history = memoryHistory("/app/rating/preferences");
  render(() => <App history={history} />);
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Preferences"));

  const more = document.querySelector<HTMLDetailsElement>("details.inline-disclosure")!;
  expect(more.open).toBe(false);
  const wants = document.querySelector<HTMLTextAreaElement>("textarea")!;
  wants.value = "Python backend in Gothenburg";
  wants.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await until(() => expect(button("Save preferences").disabled).toBe(false));
  button("Save preferences").click();
  await until(() => expect(bodyOf(fetch, "/api/pipeline/preferences")).toMatchObject({
    baseVersion: 1,
    wants: "Python backend in Gothenburg",
    avoids: "",
    dealBreakers: "",
  }));
});

test("Exclude employer on an ad appends the employer to the saved filters and skips the ad in one tap", async () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const ad = {
    item: {
      id: "99", state: "new", headline: "Konsult", employer: "Spam Bemanning AB", place: "Göteborg",
      ratingGaps: [], corrected: false, unpublished: false, canUndo: false, stateUtc: "2026-12-10T00:00:00Z",
    },
    detailsStatus: "ok", description: "Text", requirements: [], textDropped: false, origin: "feed",
    ratings: [], decisions: [], events: [],
  };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/pipeline/status") return json({ ...status, profileVersion: 2 });
    if (url === "/api/pipeline/candidates/99") return json(ad);
    if (url === "/api/pipeline/candidates/99/action") return json({ result: "done", item: { ...ad.item, state: "skipped" } });
    if (url === "/api/pipeline/profile" && init?.method === "GET") return json({ version: 2, profile: emptyProfile(), rules: [] });
    if (url === "/api/pipeline/profile" && init?.method === "POST") return json({ version: 3 });
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);

  const history = memoryHistory("/app/ad/99");
  render(() => <App history={history} />);
  await until(() => expect(document.querySelector("#ad-title")?.textContent).toBe("Konsult"));

  button("Exclude employer").click();
  await until(() => expect(bodyOf(fetch, "/api/pipeline/profile")).toMatchObject({
    baseVersion: 2,
    profile: { excludeEmployers: ["Spam Bemanning AB"] },
  }));
  await until(() => expect(bodyOf(fetch, "/api/pipeline/candidates/99/action")).toEqual({ action: "skip", reasons: ["employer"] }));
});
