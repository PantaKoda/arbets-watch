import { memoryHistory } from "@solidjs/router";
import { cleanup, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { HELP_SECTIONS, helpHref } from "./Help";
import { allLinks } from "./nav";
import { App, makeRouter } from "./routes";
import type { Status } from "./types";

afterEach(() => {
  cleanup();
  flush();
  vi.unstubAllGlobals();
});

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
  lastRefreshUtc: new Date().toISOString(),
  pcLastSeenUtc: new Date().toISOString(),
  followUps: 0,
  checkDue: false,
  profileVersion: 1,
  lowDisk: false,
  workers: {},
} as unknown as Status;

function serve() {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => (url === "/api/pipeline/status" ? json(status) : new Response("{}", { status: 404 }))),
  );
}

test("the guide has its own address, in the menu and the footer, with every section linkable", async () => {
  expect(allLinks().map((l) => l.href)).toContain("/app/help");
  expect(makeRouter(memoryHistory("/app/review")).match(helpHref("combine")).at(-1)?.pattern).not.toMatch(/\*rest$/);

  serve();
  render(() => <App history={memoryHistory("/app/help")} />);
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("How it works"));

  // Every section exists with its anchor, and the contents link to it.
  const contents = [...document.querySelectorAll<HTMLAnchorElement>(".help-contents a")].map((a) => a.getAttribute("href"));
  expect(contents).toEqual(HELP_SECTIONS.map((s) => `/app/help#${s.id}`));
  for (const s of HELP_SECTIONS) expect(document.getElementById(s.id)?.querySelector("h2")?.textContent, s.id).toBe(s.title);

  // The menu marks Help as the current page; the footer links to it.
  const current = [...document.querySelectorAll('[aria-current="page"]')].map((a) => a.textContent);
  expect(current).toContain("Help");
  expect(document.querySelector<HTMLAnchorElement>('.footer-links a[href="/app/help"]')?.textContent).toBe("How it works");

  // Plain words: none of the server's own terms.
  const text = document.querySelector("main")!.textContent!.toLowerCase();
  for (const word of ["pipeline", "lease", "triage", "candidate", "worker"]) expect(text, word).not.toContain(word);

  // Every shared rule it describes links to that rule's page; the rules each search has, to the searches.
  const links = (label: string) => [...document.querySelectorAll<HTMLAnchorElement>(`[aria-label="${label}"] .help-group-name`)].map((a) => a.getAttribute("href"));
  expect(links("Shared rules")).toEqual(["places", "hours", "employment", "employers", "requirements", "reposts"].map((p) => `/app/filters/${p}`));
  expect(links("The rules of a search")).toEqual(Array(3).fill("/app/filters#searches"));
  const filters = document.getElementById("filters")!.textContent!;
  expect(filters).toContain("fits any one of your searches");
  expect(filters).toContain("a warehouse ad doesn't have to mention Python");
  expect(document.getElementById("combine")!.textContent).toContain("another search can still keep it");
});
