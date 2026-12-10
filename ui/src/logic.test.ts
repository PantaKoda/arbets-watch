import { describe, expect, test } from "vitest";
import {
  TABS, actionsFor, adLink, ageText, bytesText, conceptChoices, dateText, deadlineText, emptyProfile, hideSettingText, isConceptId, linesToList,
  listToLines, mailLink, normalizeProfile, placeSummary, planLines, profileFileName, profileProblems, ratingText, retentionProblems, setMunicipality,
  setRegion, stateLabel, tabLabelOf, todayIso, toggleConcept, toggleReason, toggleWorktime, webLink, whenText, placesText, ruleSummaries,
  conceptRuleName, changedGroups, profileKey, pageFrom,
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
  test("keyword lines are trimmed, de-duplicated ignoring case, and survive a round trip", () => {
    expect(linesToList(" Lärare \n\nlärare\nFörskola\r\n  ")).toEqual(["Lärare", "Förskola"]);
    expect(linesToList(listToLines(["a", "b"]))).toEqual(["a", "b"]);
    expect(linesToList(undefined)).toEqual([]);
  });

  test("working hours toggle and the last kind can't be switched off", () => {
    expect(toggleWorktime(["full", "none"], "part")).toEqual(["full", "part", "none"]);
    expect(toggleWorktime(["full"], "full")).toEqual(["full"]);
  });

  test("a stored or imported profile is normalized to the form shape and loses unknown fields", () => {
    const p = normalizeProfile({
      schema: 1,
      places: { municipalities: ["PVZL_BQT_XtL"] },
      occupationFields: { mode: "keepOnly", concepts: [{ id: "apaJ_2ja_LuF", label: "Data/IT" }, { label: "no id" }], active: true },
      repost: { enabled: false, days: 14 },
      surprise: "<img src=x>",
    });
    expect(p.places.allSweden).toBe(false);
    expect(p.places.municipalities).toEqual(["PVZL_BQT_XtL"]);
    expect(p.occupationFields).toEqual({ mode: "keepOnly", concepts: [{ id: "apaJ_2ja_LuF", label: "Data/IT" }] });
    expect((p as unknown as Record<string, unknown>).surprise).toBeUndefined();
    expect(p.repost).toEqual({ enabled: false, days: 14 });
    expect(p.worktime).toEqual(["full", "part", "none"]);
    expect(normalizeProfile("nonsense")).toEqual(emptyProfile());
    expect(normalizeProfile({ occupationGroups: { mode: "sometimes" } }).occupationGroups.mode).toBe("off");
  });

  test("the form flags what the server would refuse", () => {
    expect(profileProblems(emptyProfile())).toEqual([]);
    const problems = profileProblems({
      ...emptyProfile(),
      places: { allSweden: false, regions: [], municipalities: [] },
      worktime: [],
      title: { require: ["x".repeat(81)], exclude: [] },
      occupationGroups: { mode: "exclude", concepts: [] },
      repost: { enabled: true, days: 0 },
    }).join(" ");
    for (const part of ["place", "working hours", "80 characters", "Occupation groups", "1 to 365"]) {
      expect(problems).toContain(part);
    }
  });

  test("concepts: chosen ones never vanish from the choices, and toggling keeps the observed label", () => {
    const chosen = [{ id: "B", label: "Beta" }];
    expect(conceptChoices([{ id: "A", label: "Alpha", count: 5 }], chosen).map((c) => [c.id, c.count])).toEqual([["A", 5], ["B", 0]]);
    const rule = toggleConcept({ mode: "keepOnly", concepts: chosen }, { id: "A", label: "Alpha" }, true);
    expect(rule.concepts.map((c) => c.id)).toEqual(["B", "A"]);
    expect(toggleConcept(rule, { id: "B" }, false).concepts.map((c) => c.id)).toEqual(["A"]);
    expect(isConceptId("apaJ_2ja_LuF")).toBe(true);
    expect(isConceptId("x y")).toBe(false);
    expect(isConceptId("<b>")).toBe(false);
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

  test("each rule group has a one-line summary, and Off when it lets everything through", () => {
    const fresh = ruleSummaries(emptyProfile(), regions);
    expect(fresh.map((s) => s.id)).toEqual(["places", "hours", "title", "description", "employers", "requirements", "occupations", "reposts"]);
    // A new profile lets everything through, except that reposts are marked from the start.
    expect(fresh.filter((s) => !s.off).map((s) => s.id)).toEqual(["reposts"]);
    expect(fresh.filter((s) => s.off && s.id !== "places" && s.id !== "hours").every((s) => s.summary === "Off")).toBe(true);

    const p = emptyProfile();
    p.places = { allSweden: false, regions: ["r-ha"], municipalities: ["m-gbg", "m-mdl"] };
    p.worktime = ["full"];
    p.title = { require: [], exclude: ["senior", "chef", "lead"] };
    p.description = { require: ["python"], exclude: ["körkort"] };
    p.excludeEmployers = ["Bemanning AB"];
    p.dropIfDrivingLicenceRequired = true;
    p.occupationGroups = { mode: "keepOnly", concepts: [{ id: "a", label: "A" }, { id: "b", label: "B" }] };
    p.repost = { enabled: true, days: 30 };
    const s = Object.fromEntries(ruleSummaries(p, regions).map((r) => [r.id, r.summary]));
    expect(s).toEqual({
      places: "Göteborg, Mölndal, all of Hallands län",
      hours: "Full time",
      title: "Must not have 3 words",
      description: "Must have one of 1 word; must not have 1 word",
      employers: "1 employer left out",
      requirements: "Drop ads that require a driving licence",
      occupations: `${conceptRuleName("occupationGroups")}: keep only 2`,
      reposts: "Marked when posted again within 30 days",
    });
    p.worktime = ["part", "none"];
    expect(ruleSummaries(p, regions)[1]!.summary).toBe("Part time, not given");
  });

  test("the draft's changed groups, and a stable key whatever the order of fields", () => {
    const saved = emptyProfile();
    const draft = { ...emptyProfile(), worktime: ["full" as const], repost: { enabled: true, days: 7 } };
    expect([...changedGroups(saved, draft)].sort()).toEqual(["hours", "reposts"]);
    expect(changedGroups(saved, emptyProfile()).size).toBe(0);
    const reordered = Object.fromEntries(Object.entries(saved).reverse()) as typeof saved;
    expect(profileKey(reordered)).toBe(profileKey(saved));
  });

  test("a page number from the address is a whole number from 1", () => {
    expect(pageFrom("3")).toBe(3);
    for (const bad of [undefined, "", "0", "-1", "2.5", "x", "1e9", ["4", "5"]]) expect(pageFrom(bad as string), String(bad)).toBe(bad?.[0] === "4" ? 4 : 1);
  });
});
