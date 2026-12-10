import { cleanup, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { Sheets } from "./Sheets";
import { openAd, setSheet, sheet } from "./state";
import type { CandidateDetail } from "./types";

afterEach(() => {
  cleanup();
  setSheet(undefined);
  flush();
  vi.unstubAllGlobals();
});

// jsdom has no top layer, so popover parts count as hidden to role queries: find them by their part name.
const part = (name: string) => document.querySelector<HTMLElement>(`[data-slot="${name}"]`);

const hostile = "<img src=x onerror=alert(1)>";

const detail: CandidateDetail = {
  item: {
    id: "1", state: "applied", headline: `Testare ${hostile}`, employer: `AB ${hostile}`, place: "Göteborg",
    ratingGaps: [], corrected: false, unpublished: false, canUndo: false, stateUtc: "2026-12-10T00:00:00Z",
  },
  detailsStatus: "ok",
  description: `Rad ett\n${hostile}`,
  requirements: [],
  textDropped: false,
  origin: "rules",
  ratings: [{ ratedUtc: "2026-12-09T10:00:00Z", verdict: "strong", score: 91, reason: hostile, gaps: [], model: hostile, preferenceVersion: 2 }],
  decisions: [{ id: 1, decidedUtc: "2026-12-09T11:00:00Z", action: "skip", from: "new", to: "skipped", reasons: ["other"], note: hostile, hideSetting: "off" }],
  events: [{ id: 7, kind: "interview", source: "owner", date: "2026-12-01", note: hostile, createdUtc: "2026-12-01T09:00:00Z" }],
};

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
    flush();
  }
};

test("an ad's sheet shows everything a worker or the ad posted as text, and closes", async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify(detail), { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);

  render(() => <Sheets />);
  openAd("1");
  flush();
  await vi.waitFor(async () => {
    await settle();
    expect(part("dialog-title")?.textContent).toBe(detail.item.headline);
  });

  expect(fetch).toHaveBeenCalledWith("/api/pipeline/candidates/1", expect.objectContaining({ method: "GET" }));
  expect(part("dialog-content")?.getAttribute("role")).toBe("dialog");
  const text = part("dialog-content")!.textContent!;
  expect(text).toContain(`AB ${hostile}`);
  expect(text).toContain("Rad ett");
  expect(text).toContain("Interview");
  expect(text.split(hostile).length).toBeGreaterThan(5);
  expect(document.querySelector("img")).toBeNull();

  part("dialog-close")!.click();
  flush();
  expect(sheet()).toBeUndefined();
});
