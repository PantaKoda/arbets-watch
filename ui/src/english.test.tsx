// English for ads: the switch in an opened ad, English titles in the lists, the Swedish whenever the English can't
// be had, and the setting with this month's DeepL usage.
import { memoryHistory } from "@solidjs/router";
import { cleanup, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { LANGUAGE_KEY, forgetTranslations, readLanguage, setAdLanguage, shownTitle, textKey } from "./english";
import { App } from "./routes";
import type { CandidateDetail, Status, TextAnswer, TranslationSetting, TranslationState } from "./types";

afterEach(() => {
  cleanup();
  setAdLanguage("en");
  localStorage.clear();
  forgetTranslations();
  flush();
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

const on: TranslationState = { available: true, mode: "all", health: "ready" };

function statusWith(translation: TranslationState | undefined): Status {
  return {
    tabs: { review: 1 }, states: { new: 1 }, followUps: 0, checkDue: false, profileVersion: 1, lowDisk: false, workers: {}, unexportedChanges: false,
    hideMode: "off", translation,
  };
}

const swedish = "Plock och pack.\n- Truckkort\n<img src=x onerror=alert(1)>";
const hostileEnglish = "Picking and packing.\n- Forklift licence\n<img src=x onerror=alert(1)>";

const detail = {
  item: {
    id: "77", state: "new", headline: "Lagerarbetare", headlineEnglish: "Warehouse worker", employer: "Lager AB", place: "Göteborg", worktime: "Heltid",
    url: "https://arbetsformedlingen.se/platsbanken/annonser/77", matchedSearches: [], ratingGaps: [], corrected: false, unpublished: false, canUndo: false,
    stateUtc: "2026-12-11T09:00:00Z",
  },
  description: swedish, detailsStatus: "ok", requirements: [], textDropped: false, origin: "backfill", ratings: [], decisions: [], events: [],
} as unknown as CandidateDetail;

function serve(options: { translation?: TranslationState; answer?: () => Promise<TextAnswer>; setting?: TranslationSetting }) {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === "/api/pipeline/status") return json(statusWith(options.translation));
    if (url.startsWith("/api/pipeline/candidates?")) return json({ items: [detail.item], more: false });
    if (url.endsWith("/translate")) return json(await (options.answer?.() ?? Promise.resolve({ status: "translated", text: hostileEnglish, headline: "Warehouse worker" })));
    if (url === "/api/pipeline/candidates/77") return json(detail);
    if (url === "/api/pipeline/translation") return json(options.setting ?? { ...on });
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const posts = (fetch: ReturnType<typeof serve>, end: string) => fetch.mock.calls.filter(([u, init]) => String(u).endsWith(end) && init?.method === "POST");
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text)!;
const prose = () => document.querySelector(".ad-detail .prose");

test("the language and the title to show", () => {
  expect(readLanguage(null)).toBe("en");
  expect(readLanguage("sv")).toBe("sv");
  expect(readLanguage("<script>")).toBe("en");
  expect(shownTitle({ headline: "Lagerarbetare", headlineEnglish: "Warehouse worker" }, "en")).toEqual({ text: "Warehouse worker", lang: "en", original: "Lagerarbetare" });
  expect(shownTitle({ headline: "Lagerarbetare", headlineEnglish: "Warehouse worker" }, "sv")).toEqual({ text: "Lagerarbetare", lang: "sv" });
  expect(shownTitle({ headline: "Lagerarbetare" }, "en")).toEqual({ text: "Lagerarbetare", lang: "sv" });
  // An edited text is a new key, so it is asked for again.
  expect(textKey("77", "Plock")).not.toBe(textKey("77", "Plock och pack"));
});

test("an opened ad reads in English, as text, and switches to the Swedish and back without asking again", async () => {
  const fetch = serve({ translation: on });
  render(() => <App history={memoryHistory("/app/review/77")} />);

  await until(() => expect(prose()?.textContent).toBe(hostileEnglish));
  expect(document.querySelector(".ad-detail img")).toBeNull();
  expect(prose()?.getAttribute("lang")).toBe("en");
  const title = document.querySelector("#ad-title")!;
  expect(title.getAttribute("lang")).toBe("en");
  expect(title.textContent?.trim()).toBe("Warehouse worker");
  expect(document.querySelector(".ad-head-original")?.textContent).toBe("Lagerarbetare");
  expect(document.querySelector(".ad-detail")?.textContent).toContain("Translated by DeepL");
  // The list beside it shows the English title too, with the original as its tooltip.
  expect(document.querySelector(".ad-row .ad-title")?.textContent?.trim()).toBe("Warehouse worker");
  expect(document.querySelector(".ad-row .ad-title")?.getAttribute("title")).toBe("Lagerarbetare");

  button("Swedish (original)").click();
  await until(() => expect(prose()?.textContent).toBe(swedish));
  expect(document.querySelector("#ad-title")?.textContent?.trim()).toBe("Lagerarbetare");
  expect(document.querySelector(".ad-head-original")).toBeNull();
  expect(document.querySelector(".ad-row .ad-title")?.textContent?.trim()).toBe("Lagerarbetare");
  expect(button("Swedish (original)").getAttribute("aria-pressed")).toBe("true");
  expect(localStorage.getItem(LANGUAGE_KEY)).toBe("sv");

  button("English").click();
  await until(() => expect(prose()?.textContent).toBe(hostileEnglish));
  expect(posts(fetch, "/translate")).toHaveLength(1);
});

test("while the English comes the Swedish shows, and it is replaced when it arrives", async () => {
  let arrive: (a: TextAnswer) => void = () => {};
  serve({ translation: on, answer: () => new Promise<TextAnswer>((resolve) => (arrive = resolve)) });
  render(() => <App history={memoryHistory("/app/review/77")} />);

  await until(() => expect(prose()?.textContent).toBe(swedish));
  expect(document.querySelector(".translation-note")?.textContent).toContain("Translating to English…");
  arrive({ status: "translated", text: "Picking." });
  await until(() => expect(prose()?.textContent).toBe("Picking."));
});

test.each([
  ["quota", "DeepL's characters for this month are used up: showing the original Swedish."],
  ["failed", "The translation failed: showing the original Swedish."],
  ["english", "This ad is written in English."],
] as const)("when DeepL answers %s the ad's own text shows with a note", async (status, note) => {
  serve({ translation: on, answer: async () => ({ status }) });
  render(() => <App history={memoryHistory("/app/review/77")} />);
  await until(() => expect(document.querySelector(".translation-note")?.textContent).toContain(note));
  expect(prose()?.textContent).toBe(swedish);
});

test("without a key there is no switch and nothing is asked; with titles only, the text stays Swedish", async () => {
  const fetch = serve({ translation: { available: false, mode: "all", health: "none" } });
  render(() => <App history={memoryHistory("/app/review/77")} />);
  await until(() => expect(prose()?.textContent).toBe(swedish));
  expect(document.querySelector(".lang-switch")).toBeNull();
  expect(posts(fetch, "/translate")).toHaveLength(0);
  cleanup();

  const titles = serve({ translation: { available: true, mode: "titles", health: "ready" } });
  render(() => <App history={memoryHistory("/app/review/77")} />);
  await until(() => expect(document.querySelector("#ad-title")?.textContent?.trim()).toBe("Warehouse worker"));
  expect(document.querySelector(".lang-switch")).not.toBeNull();
  expect(prose()?.textContent).toBe(swedish);
  expect(posts(titles, "/translate")).toHaveLength(0);
});

test("the setting offers three choices, saves one and shows this month's usage", async () => {
  const fetch = serve({ translation: on, setting: { ...on, usage: { used: 123_456, limit: 500_000 } } });
  render(() => <App history={memoryHistory("/app/settings/english")} />);
  await until(() => expect(document.querySelectorAll("input[name=translate]")).toHaveLength(3));
  expect(document.querySelector<HTMLInputElement>("input[value=all]")!.checked).toBe(true);
  expect(document.body.textContent?.replace(/ /g, " ")).toContain("123 456 of 500 000 characters (25 %)");
  expect(document.body.textContent).toContain("Filters and searches still match the Swedish");

  document.querySelector<HTMLInputElement>("input[value=titles]")!.click();
  await settle();
  button("Save").click();
  await until(() => expect(posts(fetch, "/api/pipeline/translation")).toHaveLength(1));
  expect(JSON.parse(String(posts(fetch, "/api/pipeline/translation")[0]![1]!.body))).toEqual({ mode: "titles" });
});

test("without a key the setting says why and its choices are off", async () => {
  serve({ translation: { available: false, mode: "all", health: "none" }, setting: { available: false, mode: "all", health: "none" } });
  render(() => <App history={memoryHistory("/app/settings/english")} />);
  await until(() => expect(document.body.textContent).toContain("set ARBETSWATCH_DEEPL_KEY in the server's environment"));
  expect([...document.querySelectorAll<HTMLInputElement>("input[name=translate]")].every((i) => i.disabled)).toBe(true);
  expect(button("Save").disabled).toBe(true);
  expect(document.querySelector(".usage-bar")).toBeNull();
});
