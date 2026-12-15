import { describe, expect, test } from "vitest";
import {
  TABS, actionsFor, adLink, ageText, bytesText, changeCount, changedGroups, dateText, deadlineText, emptyProfile, hideSettingText, mailLink,
  normalizeProfile, pageFrom, placeSummary, placesText, planLines, profileFileName, profileKey, profileProblems, ratingText, retentionProblems,
  ruleSummaries, setMunicipality, setRegion, stateLabel, tabLabelOf, todayIso, toggleReason, toggleWorktime, webLink, whenText,
} from "./logic";
import type { CandidateItem } from "./types";

const NOW = Date.parse("2026-12-10T09:00:00Z");
const item = (state: string, more: Partial<CandidateItem> = {}) => ({ state, corrected: false, canUndo: false, ...more });

describe("lists and actions", () => {
  test("the tabs are the ones the server knows", () => {
    expect(TABS.map((t) => t.id)).toEqual(["review", "hidden", "progress", "applied", "rejected", "filtered"]);
    expect(tabLabelOf("skipped")).toBe("Skipped");
    expect(tabLabelOf("ready")).toBe("Papers");
    expect(stateLabel("duplicate")).toBe("Repost");
  });

  test("actions follow the state and never offer what the server refuses", () => {
    expect(actionsFor(item("new"))).toEqual(["prepare", "skip", "applied"]);
    expect(actionsFor(item("pending"))).toEqual([]);
    expect(actionsFor(item("skipped", { canUndo: true }))).toEqual(["prepare", "undo"]);
    expect(actionsFor(item("approved", { docStatus: "failed" }))).toEqual(["retry", "applied", "skip"]);
    expect(actionsFor(item("ready"))).toEqual(["applied", "skip"]);
    expect(actionsFor(item("filtered"))).toEqual(["keep", "prepare"]);
    expect(actionsFor(item("filtered", { corrected: true, canUndo: true }))).toEqual(["prepare", "undo"]);
    expect(actionsFor(item("applied", { canUndo: true }))).toEqual(["undo"]);
  });

  test("a rating reads with its score, and a stored hiding setting reads as words", () => {
    expect(ratingText({ rating: "no", score: 12 })).toBe("Not a match · 12");
    expect(ratingText({ rating: "strong" })).toBe("Strong match");
    expect(ratingText({})).toBeNull();
    expect(hideSettingText("below:40")).toBe("Hiding below 40");
    expect(hideSettingText("off")).toBe("Hiding off");
  });

  test("skip reasons toggle and keep the buttons' order", () => {
    expect(toggleReason(["too_far"], "wrong_field")).toEqual(["wrong_field", "too_far"]);
    expect(toggleReason(["wrong_field", "too_far"], "wrong_field")).toEqual(["too_far"]);
  });
});

describe("dates", () => {
  test("times read in Swedish local time, dates as calendar days", () => {
    expect(whenText("2026-12-10T07:30:00Z", NOW)).toBe("Today 08:30");
    expect(whenText("2026-12-09T22:30:00Z", NOW)).toBe("Yesterday 23:30");
    expect(whenText("2025-03-01T12:00:00Z", NOW)).toBe("1 Mar 2025");
    expect(ageText(undefined, NOW)).toBe("never");
    expect(ageText("2026-12-10T08:55:00Z", NOW)).toBe("5 min ago");
    expect(dateText("2026-01-02")).toBe("2 Jan 2026");
    expect(dateText("garbage")).toBe("");
  });

  test("today is the Swedish date, also late in the UTC evening", () => {
    expect(todayIso(Date.parse("2026-12-10T23:30:00Z"))).toBe("2026-12-11");
    expect(todayIso(Date.parse("2026-06-30T21:59:00Z"))).toBe("2026-06-30");
    expect(todayIso(Date.parse("2026-06-30T22:00:00Z"))).toBe("2026-07-01");
  });

  test("deadlines read as days left and flag the urgent ones", () => {
    expect(deadlineText("2026-12-10T20:00:00Z", NOW)).toEqual({ text: "Apply today", urgent: true });
    expect(deadlineText("2026-12-12T20:00:00Z", NOW)).toEqual({ text: "Apply within 3 days", urgent: true });
    expect(deadlineText("2026-12-30T20:00:00Z", NOW)).toEqual({ text: "Apply within 21 days", urgent: false });
    expect(deadlineText("2026-12-01T00:00:00Z", NOW)).toEqual({ text: "Deadline passed", urgent: true });
    expect(deadlineText(undefined, NOW)).toBeNull();
    expect(deadlineText("garbage", NOW)).toBeNull();
  });
});

describe("links", () => {
  test("only Platsbanken ad pages, plain web links and plain addresses become links", () => {
    expect(adLink("https://arbetsformedlingen.se/platsbanken/annonser/12345")).not.toBeNull();
    expect(adLink("https://evil.example/platsbanken/annonser/1")).toBeNull();
    expect(webLink("javascript:alert(1)")).toBeNull();
    expect(webLink("https://user:pw@example.com/")).toBeNull();
    expect(webLink("https://example.com/jobb")).toBe("https://example.com/jobb");
    expect(mailLink("jobb@example.se", "Ref 1")).toBe("mailto:jobb@example.se?subject=Ref%201");
    expect(mailLink("a@example.se?bcc=x@y.se")).toBeNull();
  });
});

describe("rules form", () => {
  test("working hours toggle and the last kind can't be switched off", () => {
    expect(toggleWorktime(["full", "none"], "part")).toEqual(["full", "part", "none"]);
    expect(toggleWorktime(["full"], "full")).toEqual(["full"]);
  });

  test("a stored or imported profile is normalized to places and working hours only and drops legacy/unknown fields", () => {
    const p = normalizeProfile({
      schema: 1,
      places: { municipalities: ["PVZL_BQT_XtL"] },
      worktime: ["full", "none"],
      employmentTypes: { mode: "keepOnly", concepts: [{ id: "kpPX_CNN_gDU", label: "Vanlig anställning" }] },
      excludeEmployers: ["bemanning"],
      searches: [{ id: "data", name: "Data" }],
      repost: { enabled: false, days: 14 },
      surprise: "<img src=x>",
    });
    expect(p).toEqual({
      schema: 2,
      places: { allSweden: false, regions: [], municipalities: ["PVZL_BQT_XtL"] },
      worktime: ["full", "none"],
    });
    expect(normalizeProfile("nonsense")).toEqual(emptyProfile());
  });

  test("the form flags missing places or working hours", () => {
    expect(profileProblems(emptyProfile())).toEqual([]);
    const problems = profileProblems({
      schema: 2,
      places: { allSweden: false, regions: [], municipalities: [] },
      worktime: [],
    }).join(" ");
    expect(problems).toContain("place");
    expect(problems).toContain("working hours");
  });

  test("a whole region absorbs its municipalities; a partial choice never selects the region", () => {
    const regions = [{ id: "R", label: "Hallands län", municipalities: [{ id: "M1", label: "Halmstad" }, { id: "M2", label: "Varberg" }] }];
    const some = setMunicipality({ allSweden: true, regions: [], municipalities: [] }, "M1", true);
    expect(some).toEqual({ allSweden: false, regions: [], municipalities: ["M1"] });
    expect(setRegion(some, regions[0]!, true)).toEqual({ allSweden: false, regions: ["R"], municipalities: [] });
    expect(placeSummary(some, regions)).toBe("Halmstad");
    expect(placeSummary({ allSweden: true, regions: [], municipalities: [] }, regions)).toBe("All of Sweden");
  });
});

describe("storage", () => {
  test("sizes and the clear plan read as words", () => {
    expect(bytesText(512)).toBe("512 B");
    expect(bytesText(undefined)).toBe("unknown");
    expect(bytesText(200 * 1024 * 1024).endsWith("MB")).toBe(true);
    const lines = planLines({ droppedRows: 3, unpublishedRows: 0, fingerprints: 12, heldBackUnexported: 5 });
    expect(lines).toHaveLength(2);
    expect(lines[0]!.startsWith("3 ")).toBe(true);
  });

  test("retention periods are 1 to 3650 days each", () => {
    expect(retentionProblems({ droppedDays: 30, unpublishedDays: 30 })).toEqual([]);
    expect(retentionProblems({ droppedDays: 0, unpublishedDays: Number.NaN })).toHaveLength(2);
  });

  test("the rules file name carries the version and the date", () => {
    expect(profileFileName(4, NOW)).toBe("arbetswatch-rules-v4-2026-12-10.json");
  });
});

describe("filter overview", () => {
  const regions = [
    { id: "r-vg", label: "Västra Götalands län", municipalities: [{ id: "m-gbg", label: "Göteborg" }, { id: "m-mdl", label: "Mölndal" }] },
    { id: "r-ha", label: "Hallands län", municipalities: [{ id: "m-hst", label: "Halmstad" }] },
  ];

  test("places read as names, shortened with a count", () => {
    const places = { allSweden: false, regions: ["r-ha"], municipalities: ["m-mdl", "m-gbg"] };
    expect(placesText(places, regions)).toBe("Göteborg, Mölndal, all of Hallands län");
    expect(placesText({ allSweden: true, regions: [], municipalities: [] }, regions)).toBe("All of Sweden, and ads without a place");
    expect(placesText({ allSweden: false, regions: [], municipalities: [] }, regions)).toBe("None chosen");
    expect(placesText({ allSweden: false, regions: ["r-ha"], municipalities: [] }, regions)).toBe("All of Hallands län");
    expect(placesText(places, regions, 2)).toBe("Göteborg and 2 more");
    expect(placesText({ allSweden: false, regions: [], municipalities: ["unknown-id"] }, regions)).toBe("unknown-id");
  });

  test("only places and working hours are summarized", () => {
    const fresh = ruleSummaries(emptyProfile(), regions);
    expect(fresh.map((s) => s.id)).toEqual(["places", "hours"]);
    expect(fresh.filter((s) => !s.off)).toEqual([]);

    const p = emptyProfile();
    p.places = { allSweden: false, regions: ["r-ha"], municipalities: ["m-gbg", "m-mdl"] };
    p.worktime = ["full"];
    const s = Object.fromEntries(ruleSummaries(p, regions).map((r) => [r.id, r.summary]));
    expect(s).toEqual({
      places: "Göteborg, Mölndal, all of Hallands län",
      hours: "Full time",
    });
    p.worktime = ["part", "none"];
    expect(ruleSummaries(p, regions)[1]!.summary).toBe("Part time, not given");
  });

  test("changedGroups and profileKey track places and working hours stably", () => {
    const saved = emptyProfile();
    const draft = { ...saved, worktime: ["full"] };
    expect([...changedGroups(saved, draft)]).toEqual(["hours"]);
    expect(changeCount(saved, draft)).toBe(1);
    expect(changedGroups(saved, emptyProfile()).size).toBe(0);

    const reordered = Object.fromEntries(Object.entries(saved).reverse()) as typeof saved;
    expect(profileKey(reordered)).toBe(profileKey(saved));
  });

  test("a page number from the address is a whole number from 1", () => {
    expect(pageFrom("3")).toBe(3);
    for (const bad of [undefined, "", "0", "-1", "2.5", "x", "1e9", ["4", "5"]]) expect(pageFrom(bad as string), String(bad)).toBe(bad?.[0] === "4" ? 4 : 1);
  });
});
