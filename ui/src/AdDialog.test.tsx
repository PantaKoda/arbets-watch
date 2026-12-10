import { cleanup, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, test } from "vitest";
import { AdDialog } from "./AdDialog";
import type { CandidateItem } from "./types";

afterEach(cleanup);

// jsdom has no top layer, so popover parts count as hidden to role queries: find them by their part name.
const part = (name: string) => document.querySelector<HTMLElement>(`[data-slot="${name}"]`);

const item: CandidateItem = {
  id: "1", state: "pending", headline: "Testare <img src=x onerror=alert(1)>", employer: "AB", place: "Göteborg", worktime: null,
  publishedUtc: null, deadlineUtc: null, url: null, rating: null, ratingReason: null, ratingGaps: [], decisionReason: null,
  docStatus: null, appliedUtc: null, unpublished: false, canUndo: false, stateUtc: "2026-12-10T00:00:00Z",
};

test("the dialog shows an ad's title as text and closes", () => {
  const [open, setOpen] = createSignal<CandidateItem | undefined>(item);
  render(() => <AdDialog item={open()} onClose={() => setOpen(undefined)} />);
  flush();

  expect(part("dialog-content")?.getAttribute("role")).toBe("dialog");
  expect(part("dialog-title")?.textContent).toBe(item.headline);
  expect(document.querySelector("img")).toBeNull();

  part("dialog-close")!.click();
  flush();
  expect(open()).toBeUndefined();
});
