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
  days: 30, evaluated: 120, kept: 40, dropped: 80, duplicates: 0, perRule: [{ rule: "worktime", name: "Working hours", count: 80 }],
  wouldChange: 12, alreadyHandled: 0, awaitingDetails: 0, notYetCandidates: 5, keptSamples: [], droppedSamples: [],
  earlier: { ads: 0, kept: 0, perRule: [], droppedSamples: [] },
  total: {
    ads: 300, kept: 40, unsure: 0, dropped: 260, duplicates: 0, perRule: [{ rule: "worktime", name: "Working hours", count: 260 }], perSearch: [],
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

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text)!;

test("editing working hours shows the unsaved bar, previews, and saves cleanly", async () => {
  const fetch = serve();
  const history = memoryHistory("/app/filters/hours");
  render(() => <App history={history} />);
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Working hours"));
  expect(document.querySelector(".unsaved-bar")).toBeNull();

  checkbox("Part time").click();
  checkbox("Not given").click();
  await until(() => expect(document.querySelector(".unsaved-bar")?.textContent).toContain("1 filter changed"));

  history.set({ value: "/app/filters" });
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Filters"));
  const hoursHeading = [...document.querySelectorAll("section.panel")].find((s) => s.querySelector("h2")?.textContent?.includes("Working hours"))!;
  expect(hoursHeading.textContent).toContain("Changed");
  expect(hoursHeading.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  expect(document.body.textContent).toContain("No filters saved yet");

  const guide = [...document.querySelectorAll('a[href="/app/help#filters"]')].map((a) => (a.closest(".callout") ? "notice" : "page"));
  expect(guide.sort()).toEqual(["notice", "page"]);

  document.querySelector<HTMLAnchorElement>('.unsaved-bar a[href="/app/filters/preview"]')!.click();
  await until(() => expect(history.get()).toBe("/app/filters/preview"));
  await until(() => expect(bodyOf(fetch, "/api/pipeline/profile/preview")?.profile).toEqual({
    schema: 2,
    places: { allSweden: true, regions: [], municipalities: [] },
    worktime: ["full"],
  }));
  await until(() => expect(document.querySelector(".stat-value")?.textContent).toBe("40"));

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

test("Filters shows only Places and Working hours and saves directly without going through Preview", async () => {
  const fetch = serve(emptyProfile(), 1);
  const history = memoryHistory("/app/filters");
  render(() => <App history={history} />);
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Filters"));

  const headings = [...document.querySelectorAll("main h2")].map((h) => h.textContent?.trim());
  expect(headings).toEqual(["Places", "Working hours"]);
  expect(document.body.textContent).not.toContain("Templates");
  expect(document.body.textContent).not.toContain("Employers");
  expect(document.body.textContent).not.toContain("Reposts");

  checkbox("Part time").click();
  await until(() => expect(document.querySelector(".unsaved-bar")).not.toBeNull());

  button("Save and show ads").click();
  await until(() => expect(bodyOf(fetch, "/api/pipeline/profile")).toMatchObject({
    baseVersion: 1,
    bringInDays: 30,
    profile: { schema: 2, places: { allSweden: true, regions: [], municipalities: [] }, worktime: ["full", "none"] },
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
