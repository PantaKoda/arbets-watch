// Saving with a bring-in, To review while ads come in and when it is empty, and an ad's text while it is fetched.
import { memoryHistory } from "@solidjs/router";
import { cleanup, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { bringInView, emptyProfile, readingTime, reviewEmpty } from "./logic";
import { App } from "./routes";
import type { BringIn, CandidateDetail, Preview, Status } from "./types";

afterEach(() => {
  cleanup();
  flush();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
    flush();
  }
};

const until = (check: () => void, timeout = 2000) =>
  vi.waitFor(
    async () => {
      await settle();
      check();
    },
    { timeout },
  );

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

const tabs = { review: 0, progress: 0, applied: 0, rejected: 0, hidden: 0, filtered: 0 };
const noStates = { pending: 0, new: 0, filtered: 0, duplicate: 0, approved: 0 };

function statusWith(more: Partial<Status>): Status {
  return { tabs, states: noStates, followUps: 0, checkDue: false, profileVersion: 1, lowDisk: false, workers: {}, unexportedChanges: false, hideMode: "off", ...more };
}

const bringIn: BringIn = { startedUtc: "2026-12-11T09:00:00Z", days: 30, changed: 0, added: 2351, likely: 275, left: 2200, likelyLeft: 155 };

const preview = {
  days: 30, evaluated: 0, kept: 0, dropped: 0, duplicates: 0, perRule: [], wouldChange: 0, alreadyHandled: 0, awaitingDetails: 0, notYetCandidates: 2351,
  keptSamples: [], droppedSamples: [], earlier: { ads: 2351, kept: 275, perRule: [], droppedSamples: [] },
  total: { ads: 2351, kept: 275, unsure: 225, dropped: 2071, duplicates: 5, perRule: [], perSearch: [], factsUnknown: 0, textUnknown: 2351, keptSamples: [] },
} as unknown as Preview;

// ---- Pure parts ------------------------------------------------------------------------------------------------

/** Swedish number formatting groups thousands with a no-break space. */
const plain = (text: string | undefined) => (text ?? "").replace(/\u00a0/g, " ");

test("the progress reads the likely matches first, then the rest, and says how long it takes", () => {
  expect(bringInView(undefined, 0)).toBeNull();
  expect(bringInView({ ...bringIn, left: 0, likelyLeft: 0 }, 0)).toBeNull();

  const first = bringInView(bringIn, 2200)!;
  expect(first).toMatchObject({ active: true, done: 120, of: 275, title: "Bringing in ads from the last 30 days" });
  expect(first.line).toContain("120 of 275 likely matches read");
  expect(first.line).toContain("about 7 minutes left");
  expect(plain(first.more)).toContain("Then 2 076 more ads are checked");

  const rest = bringInView({ ...bringIn, likelyLeft: 0, left: 1000 }, 1000)!;
  expect(rest).toMatchObject({ title: "The likely matches are in", done: 1351, of: 2351 });
  expect(plain(rest.line)).toContain("Checking the other 1 000 ads");

  // No bring-in, but new ads waiting for their text.
  expect(bringInView(undefined, 3)).toMatchObject({ active: true, title: "Reading new ads", of: 0 });
  expect(readingTime(0)).toBe("");
  expect(readingTime(20)).toBe("about a minute");
  expect(readingTime(3000)).toBe("about 2 hours");
});

test("To review knows why it is empty: no filters, ads still coming, none brought in, or all looked at", () => {
  expect(reviewEmpty(statusWith({ profileVersion: 0 }))).toBe("no-filters");
  expect(reviewEmpty(statusWith({ states: { ...noStates, pending: 4 } }))).toBe("bringing-in");
  expect(reviewEmpty(statusWith({ bringIn }))).toBe("bringing-in");
  expect(reviewEmpty(statusWith({}))).toBe("nothing-in");
  expect(reviewEmpty(statusWith({ bringIn: { ...bringIn, added: 0, likely: 0, left: 0, likelyLeft: 0 } }))).toBe("nothing-in");
  expect(reviewEmpty(statusWith({ states: { ...noStates, filtered: 12, approved: 1 } }))).toBe("caught-up");
});

// ---- Pages ---------------------------------------------------------------------------------------------------------

function serve(options: { status: () => Status; detail?: () => CandidateDetail; items?: () => unknown[] }) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/pipeline/status") return json(options.status());
    if (url === "/api/places") return json([]);
    if (url === "/api/pipeline/profile" && init?.method === "GET") return json({ version: options.status().profileVersion, profile: emptyProfile(), rules: [] });
    if (url === "/api/pipeline/profile/preview") return json(preview);
    if (url === "/api/pipeline/profile") return json({ version: 1, bringIn: { changed: 0, added: 2351, likely: 275, startedUtc: bringIn.startedUtc } });
    if (url === "/api/pipeline/profile/rerun") return json({ changed: 0, added: 40, likely: 12, startedUtc: bringIn.startedUtc });
    if (url.startsWith("/api/pipeline/candidates?")) return json({ items: options.items?.() ?? [], more: false });
    if (url.endsWith("/fetch")) return json({ waiting: true });
    if (url.startsWith("/api/pipeline/candidates/") && options.detail) return json(options.detail());
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const bodyOf = (fetch: ReturnType<typeof serve>, url: string) => {
  const call = fetch.mock.calls.findLast(([u, init]) => u === url && init?.method === "POST");
  return call ? JSON.parse(String(call[1]!.body)) : undefined;
};

test("saving with the bring-in on sends the previewed days and lands in To review, which shows the progress", async () => {
  let current = statusWith({ profileVersion: 0 });
  const fetch = serve({ status: () => current });
  const history = memoryHistory("/app/filters/preview");
  render(() => <App history={history} />);

  await until(() => expect(document.querySelector(".stat-value")?.textContent).toBe("50–275"));
  // The preview says plainly that it only counts.
  expect(document.body.textContent).toContain("A preview only counts");
  expect(document.body.textContent).toContain("Counted only: none of these ads is in To review until you save and bring them in.");
  expect(document.querySelector(".field-hint")?.textContent).toContain("This brings about 50–275 ads into To review");
  expect(document.querySelector<HTMLInputElement>(".bring-in-choice .days-input")!.value).toBe("30");

  current = statusWith({ bringIn, states: { ...noStates, pending: 2200 } });
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Save and bring in ads"))!.click();
  await until(() => expect(bodyOf(fetch, "/api/pipeline/profile")).toMatchObject({ baseVersion: 0, bringInDays: 30 }));
  await until(() => expect(history.get()).toBe("/app/review"));
  await until(() => expect(document.querySelector(".bring-in")?.textContent).toContain("120 of 275 likely matches read"));
  expect(document.querySelector<HTMLProgressElement>(".bring-in-bar")!.value).toBe(120);
  expect(document.querySelector(".empty-title")?.textContent).toBe("Bringing in ads…");
});

test("To review fills by itself while ads come in", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let items: unknown[] = [];
  let current = statusWith({ bringIn, states: { ...noStates, pending: 2200 } });
  serve({ status: () => current, items: () => items });
  render(() => <App history={memoryHistory("/app/review")} />);
  await until(() => expect(document.querySelector(".empty-title")?.textContent).toBe("Bringing in ads…"));

  items = [{ id: "1", state: "new", headline: "Python-utvecklare", ratingGaps: [], corrected: false, unpublished: false, canUndo: false, stateUtc: bringIn.startedUtc }];
  current = statusWith({ bringIn: { ...bringIn, likelyLeft: 100, left: 2145 }, tabs: { ...tabs, review: 1 }, states: { ...noStates, pending: 2145, new: 1 } });
  await vi.advanceTimersByTimeAsync(5_000);
  await until(() => expect(document.querySelector(".ad-title")?.textContent).toBe("Python-utvecklare"));
  expect(document.querySelector(".bring-in")?.textContent).toContain("175 of 275");
});

test("an empty To review says which case it is, and can bring in ads where it stands", async () => {
  let current = statusWith({ profileVersion: 0 });
  const fetch = serve({ status: () => current });
  const history = memoryHistory("/app/review");
  const view = render(() => <App history={history} />);
  await until(() => expect(document.querySelector(".empty-title")?.textContent).toBe("Nothing here until filters are saved"));
  // The first-run notice above it carries the way to the filters.
  expect(document.querySelector(".callout")?.textContent).toContain("No filters saved yet");
  view.unmount();

  current = statusWith({});
  const again = render(() => <App history={memoryHistory("/app/review")} />);
  await until(() => expect(document.querySelector(".empty-title")?.textContent).toBe("Your filters are saved, but no ads are in yet"));
  expect(document.body.textContent).toContain("Ads published before you saved come in only when you bring them in.");
  const go = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Bring in ads from the last 30 days"))!;
  current = statusWith({ bringIn: { ...bringIn, added: 40, likely: 12, left: 40, likelyLeft: 12 }, states: { ...noStates, pending: 40 } });
  go.click();
  await until(() => expect(bodyOf(fetch, "/api/pipeline/profile/rerun")).toEqual({ days: 30 }));
  await until(() => expect(document.querySelector(".bring-in")?.textContent).toContain("0 of 12 likely matches read"));
  again.unmount();

  current = statusWith({ states: { ...noStates, filtered: 12, approved: 2 }, tabs: { ...tabs, filtered: 12 } });
  render(() => <App history={memoryHistory("/app/review")} />);
  await until(() => expect(document.querySelector(".empty-title")?.textContent).toBe("All caught up"));
  expect([...document.querySelectorAll(".empty a")].map((a) => a.getAttribute("href"))).toEqual(["/app/lists/filtered", "/app/filters/rerun"]);
  expect(document.querySelector(".bring-in")).toBeNull();
});

const hostile = "<img src=x onerror=alert(1)>";

function detailWith(more: Partial<CandidateDetail>): CandidateDetail {
  return {
    item: {
      id: "77", state: "new", headline: "Lagerarbetare", employer: "Lager AB", place: "Göteborg", worktime: "Heltid", url: "https://arbetsformedlingen.se/platsbanken/annonser/77",
      deadlineUtc: "2027-01-31T22:59:59Z", matchedSearches: [{ id: "warehouse-worker", name: "Warehouse worker" }], ratingGaps: [], corrected: false, unpublished: false,
      canUndo: false, stateUtc: bringIn.startedUtc, decisionReason: "Kept: in Göteborg, Heltid, matches “Warehouse worker”.",
    },
    detailsStatus: "ok", requirements: [], textDropped: false, origin: "backfill", ratings: [], decisions: [], events: [],
    ...more,
  } as unknown as CandidateDetail;
}

test("an open ad shows its text near the top, as text, with employer, place, hours, deadline, labels and Platsbanken", async () => {
  serve({ status: () => statusWith({}), detail: () => detailWith({ description: `Plock och pack.\n${hostile}` }) });
  render(() => <App history={memoryHistory("/app/review/77")} />);
  await until(() => expect(document.querySelector(".ad-detail .prose")?.textContent).toBe(`Plock och pack.\n${hostile}`));
  expect(document.querySelector(".ad-detail img")).toBeNull();

  const headings = [...document.querySelectorAll(".ad-detail h2")].map((h) => h.textContent);
  expect(headings.indexOf("About the job")).toBe(headings.indexOf("Why it is here") + 1);
  expect(document.querySelector(".ad-head-meta")?.textContent).toBe("Lager AB · Göteborg · Heltid");
  expect(document.querySelector(".ad-head .badges")?.textContent).toMatch(/Apply within \d+ days/);
  expect(document.querySelector(".ad-detail .search-badge")?.textContent).toBe("Warehouse worker");
  expect(document.querySelector<HTMLAnchorElement>(".ad-head a[target=_blank]")!.href).toBe("https://arbetsformedlingen.se/platsbanken/annonser/77");
});

test("an ad whose text isn't fetched says so, asks for it, and fills it in when it arrives", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let detail = detailWith({ detailsStatus: "pending", item: { ...detailWith({}).item, state: "approved" } });
  const fetch = serve({ status: () => statusWith({}), detail: () => detail });
  render(() => <App history={memoryHistory("/app/ad/77")} />);
  await until(() => expect(document.querySelector(".fetching")?.textContent).toContain("Fetching the ad text…"));
  expect(document.querySelector(".fetching a")?.textContent).toBe("Read it on Platsbanken");

  detail = detailWith({ detailsStatus: "ok", description: "Truckkort är meriterande." });
  await vi.advanceTimersByTimeAsync(5_000);
  await until(() => expect(document.querySelector(".ad-detail .prose")?.textContent).toBe("Truckkort är meriterande."));
  expect(fetch.mock.calls.filter(([u, init]) => u === "/api/pipeline/candidates/77/fetch" && init?.method === "POST")).toHaveLength(1);
  expect(document.querySelector(".fetching")).toBeNull();
});

test("an ad JobSearch never had says so instead of a blank body", async () => {
  serve({ status: () => statusWith({}), detail: () => detailWith({ detailsStatus: "missing" }) });
  render(() => <App history={memoryHistory("/app/ad/77")} />);
  await until(() => expect(document.querySelector(".ad-detail .detail-section p.muted")?.textContent).toContain("JobSearch doesn't have this ad's text."));
});
