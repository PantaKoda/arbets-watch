import { memoryHistory } from "@solidjs/router";
import { cleanup, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { allLinks, to } from "./nav";
import { makeRouter, App } from "./routes";
import type { CandidateDetail, CandidatePage, Status } from "./types";

afterEach(() => {
  cleanup();
  flush();
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
    flush();
  }
};

const hostile = "<img src=x onerror=alert(1)>";

const status: Status = {
  tabs: { review: 30, progress: 0, applied: 0, rejected: 0, hidden: 0, filtered: 0 },
  lastRefreshUtc: new Date().toISOString(),
  pcLastSeenUtc: new Date().toISOString(),
  followUps: 0,
  checkDue: false,
  profileVersion: 3,
  lowDisk: false,
  workers: {},
} as unknown as Status;

const item = {
  id: "42",
  state: "new",
  headline: `Testare ${hostile}`,
  employer: `AB ${hostile}`,
  place: "Göteborg",
  ratingGaps: [],
  corrected: false,
  unpublished: false,
  canUndo: false,
  stateUtc: "2026-12-10T00:00:00Z",
};

const detail: CandidateDetail = {
  item,
  detailsStatus: "ok",
  description: `Rad ett\n${hostile}`,
  requirements: [],
  textDropped: false,
  origin: "rules",
  ratings: [{ ratedUtc: "2026-12-09T10:00:00Z", verdict: "strong", score: 91, reason: hostile, gaps: [], model: hostile, preferenceVersion: 2 }],
  decisions: [{ id: 1, decidedUtc: "2026-12-09T11:00:00Z", action: "skip", from: "new", to: "skipped", reasons: ["other"], note: hostile, hideSetting: "off" }],
  events: [{ id: 7, kind: "interview", source: "owner", date: "2026-12-01", note: hostile, createdUtc: "2026-12-01T09:00:00Z" }],
} as unknown as CandidateDetail;

function serve(): ReturnType<typeof vi.fn> {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const fetch = vi.fn(async (url: string) => {
    if (url.startsWith("/api/pipeline/status")) return json(status);
    if (url.startsWith("/api/pipeline/candidates?")) return json({ items: [item], more: false } satisfies Partial<CandidatePage>);
    if (url.startsWith("/api/pipeline/candidates/42")) return json(detail);
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("every page in the menu has a route of its own", () => {
  const router = makeRouter(memoryHistory("/app/review"));
  for (const link of allLinks()) {
    const matches = router.match(link.href);
    expect(matches.length, link.href).toBeGreaterThan(0);
    expect(matches.at(-1)?.pattern, link.href).not.toMatch(/\*rest$/);
  }
  expect(router.match(to("/no-such-page")).at(-1)?.pattern).toMatch(/\*rest$/);
  expect(router.match(to("/filters/no-such-rule")).at(-1)?.pattern).toMatch(/\*rest$/);
  expect(router.match(to("/review/42")).at(-1)?.params).toEqual({ id: "42" });
});

test("an ad opens at its own address beside its list, its text shown as text", async () => {
  const fetch = serve();
  const history = memoryHistory("/app/review/42?page=2");
  render(() => <App history={history} />);
  await vi.waitFor(async () => {
    await settle();
    expect(document.querySelector("#ad-title")?.textContent).toBe(item.headline);
  });

  expect(fetch).toHaveBeenCalledWith("/api/pipeline/candidates?tab=review&offset=25&limit=25", expect.anything());
  expect(fetch).toHaveBeenCalledWith("/api/pipeline/candidates/42", expect.anything());
  const text = document.body.textContent!;
  expect(text).toContain(`AB ${hostile}`);
  expect(text.split(hostile).length).toBeGreaterThan(5);
  expect(document.querySelector("img")).toBeNull();

  // The ad's way back keeps the list's page; the menu marks To review as the current page.
  expect(document.querySelector<HTMLAnchorElement>(".detail-bar .back-link")?.getAttribute("href")).toBe("/app/review?page=2");
  const current = [...document.querySelectorAll('[aria-current="page"]')].map((a) => a.textContent);
  expect(current.some((t) => t?.startsWith("Review"))).toBe(true);
});

test("the start address goes to To review, and an unknown one says so", async () => {
  serve();
  const history = memoryHistory("/app/");
  render(() => <App history={history} />);
  await vi.waitFor(async () => {
    await settle();
    expect(history.get()).toBe("/app/review");
  });
  cleanup();

  render(() => <App history={memoryHistory("/app/nothing-here")} />);
  await vi.waitFor(async () => {
    await settle();
    expect(document.body.textContent).toContain("No page at this address");
  });
});
