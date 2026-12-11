import { describe, expect, test } from "vitest";
import {
  TABS, actionsFor, adLink, ageText, bytesText, conceptChoices, dateText, deadlineText, emptyProfile, hideSettingText, isConceptId, linesToList,
  listToLines, mailLink, normalizeProfile, placeSummary, planLines, profileFileName, profileProblems, ratingText, retentionProblems, setMunicipality,
  setRegion, stateLabel, tabLabelOf, todayIso, toggleConcept, toggleReason, toggleWorktime, webLink, whenText, placesText, ruleSummaries,
  changedGroups, profileKey, pageFrom, MAX_SEARCHES, addSearch, changeCount, changedSearches, duplicateSearch, emptySearch, isSearchId, removeSearch,
  searchSummary, updateSearch,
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
      schema: 2,
      places: { municipalities: ["PVZL_BQT_XtL"] },
      employmentTypes: { mode: "keepOnly", concepts: [{ id: "kpPX_CNN_gDU", label: "Vanlig anställning" }, { label: "no id" }], active: true },
      searches: [{ id: "data", name: "Data", occupationFields: { mode: "keepOnly", concepts: [{ id: "apaJ_2ja_LuF", label: "Data/IT" }] }, extra: 1 }],
      repost: { enabled: false, days: 14 },
      surprise: "<img src=x>",
    });
    expect(p.places.allSweden).toBe(false);
    expect(p.places.municipalities).toEqual(["PVZL_BQT_XtL"]);
    expect(p.employmentTypes).toEqual({ mode: "keepOnly", concepts: [{ id: "kpPX_CNN_gDU", label: "Vanlig anställning" }] });
    expect(p.searches).toEqual([
      { ...emptySearch("data", "Data"), occupationFields: { mode: "keepOnly", concepts: [{ id: "apaJ_2ja_LuF", label: "Data/IT" }] } },
    ]);
    expect((p as unknown as Record<string, unknown>).surprise).toBeUndefined();
    expect(p.repost).toEqual({ enabled: false, days: 14 });
    expect(p.worktime).toEqual(["full", "part", "none"]);
    expect(normalizeProfile("nonsense")).toEqual(emptyProfile());
    expect(normalizeProfile({ schema: 2, durations: { mode: "sometimes" } }).durations.mode).toBe("off");
  });

  test("an old rules file (schema 1) becomes the same shared rules and one search, “My search”", () => {
    const old = {
      schema: 1,
      places: { allSweden: false, regions: ["r-ha"], municipalities: ["m-gbg"] },
      worktime: ["full", "none"],
      occupationFields: { mode: "off", concepts: [] },
      occupationGroups: { mode: "keepOnly", concepts: [{ id: "DJh5_yyF_hEM", label: "Mjukvaru- och systemutvecklare m.fl." }] },
      title: { require: ["utvecklare"], exclude: ["senior"] },
      description: { require: [], exclude: ["konsultuppdrag"] },
      excludeEmployers: ["bemanning"],
      dropIfDrivingLicenceRequired: true,
      dropIfExperienceRequired: false,
      employmentTypes: { mode: "exclude", concepts: [{ id: "Hour_ly_0001", label: "Behovsanställning" }] },
      durations: { mode: "off", concepts: [] },
      repost: { enabled: true, days: 21 },
    };
    const p = normalizeProfile(old);
    expect(p.schema).toBe(2);
    expect(p).toMatchObject({
      places: old.places,
      worktime: old.worktime,
      excludeEmployers: ["bemanning"],
      dropIfDrivingLicenceRequired: true,
      employmentTypes: old.employmentTypes,
      repost: { enabled: true, days: 21 },
    });
    expect(p.searches).toEqual([
      {
        id: "my-search",
        name: "My search",
        occupationFields: { mode: "off", concepts: [] },
        occupationGroups: old.occupationGroups,
        title: old.title,
        description: old.description,
      },
    ]);
    expect(profileProblems(p)).toEqual([]);
    // Read again (a draft kept in the tab, or a file exported now) it stays the same.
    expect(normalizeProfile(JSON.parse(JSON.stringify(p)))).toEqual(p);

    // With no occupation or word rules there was nothing to search for: no search, and the shared rules decide alone.
    expect(normalizeProfile({ schema: 1, places: { allSweden: true }, worktime: ["full"], title: { require: [], exclude: [] } }).searches).toEqual([]);
  });

  test("the form flags what the server would refuse", () => {
    expect(profileProblems(emptyProfile())).toEqual([]);
    const problems = profileProblems({
      ...emptyProfile(),
      places: { allSweden: false, regions: [], municipalities: [] },
      worktime: [],
      durations: { mode: "exclude", concepts: [] },
      repost: { enabled: true, days: 0 },
      searches: [{ ...emptySearch("dev", "Dev"), title: { require: ["x".repeat(81)], exclude: [] }, occupationGroups: { mode: "exclude", concepts: [] } }],
    }).join(" ");
    for (const part of ["place", "working hours", "Durations", "1 to 365", "Dev: Title must contain", "80 characters", "Dev: Occupation groups"]) {
      expect(problems).toContain(part);
    }
  });

  test("searches: names and IDs are unique, there are at most 20, and empty or copied ones can be added", () => {
    let p = addSearch(emptyProfile(), emptySearch("x", "Python developer"));
    p = addSearch(p, emptySearch("x", "Python developer"));
    p = addSearch(p, emptySearch("x", "Lager & Logistik, Göteborg"));
    expect(p.searches.map((s) => [s.id, s.name])).toEqual([
      ["python-developer", "Python developer"],
      ["python-developer-2", "Python developer 2"],
      ["lager-logistik-goteborg", "Lager & Logistik, Göteborg"],
    ]);
    expect(p.searches.every((s) => isSearchId(s.id))).toBe(true);
    expect(profileProblems(p)).toEqual([]);

    const copy = duplicateSearch({ ...p, searches: [{ ...p.searches[0]!, title: { require: ["python"], exclude: [] } }] }, "python-developer");
    expect(copy.searches[1]).toMatchObject({ id: "python-developer-copy", name: "Python developer (copy)", title: { require: ["python"], exclude: [] } });
    expect(removeSearch(p, "python-developer-2").searches.map((s) => s.id)).toEqual(["python-developer", "lager-logistik-goteborg"]);
    expect(updateSearch(p, "python-developer", (s) => ({ ...s, name: "Py" })).searches[0]!.name).toBe("Py");

    const clash = { ...p, searches: [p.searches[0]!, { ...p.searches[1]!, name: "PYTHON DEVELOPER" }, { ...p.searches[2]!, id: "Bad Id" }] };
    expect(profileProblems(clash).join(" ")).toContain("Two searches are called “PYTHON DEVELOPER”");
    expect(profileProblems(clash).join(" ")).toContain("“Bad Id” isn't usable");
    expect(profileProblems(updateSearch(p, "python-developer", (s) => ({ ...s, name: " " }))).join(" ")).toContain("1 to 60 characters");

    let full = emptyProfile();
    for (let i = 0; i < MAX_SEARCHES + 2; i++) full = addSearch(full, emptySearch("s", "Search"));
    expect(full.searches.length).toBe(MAX_SEARCHES);
    expect(new Set(full.searches.map((s) => s.name)).size).toBe(MAX_SEARCHES);
    expect(profileProblems({ ...full, searches: [...full.searches, emptySearch("extra", "Extra")] })).toContain("At most 20 searches.");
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

  test("each shared rule group has a one-line summary, and Off when it lets everything through", () => {
    const fresh = ruleSummaries(emptyProfile(), regions);
    expect(fresh.map((s) => s.id)).toEqual(["places", "hours", "employment", "employers", "requirements", "reposts"]);
    // A new profile lets everything through, except that reposts are marked from the start.
    expect(fresh.filter((s) => !s.off).map((s) => s.id)).toEqual(["reposts"]);

    const p = emptyProfile();
    p.places = { allSweden: false, regions: ["r-ha"], municipalities: ["m-gbg", "m-mdl"] };
    p.worktime = ["full"];
    p.excludeEmployers = ["Bemanning AB"];
    p.dropIfDrivingLicenceRequired = true;
    p.employmentTypes = { mode: "exclude", concepts: [{ id: "a", label: "Behovsanställning" }] };
    p.repost = { enabled: true, days: 30 };
    const s = Object.fromEntries(ruleSummaries(p, regions).map((r) => [r.id, r.summary]));
    expect(s).toEqual({
      places: "Göteborg, Mölndal, all of Hallands län",
      hours: "Full time",
      employment: "Employment types: not Behovsanställning",
      employers: "1 employer left out",
      requirements: "Drop ads that require a driving licence",
      reposts: "Marked when posted again within 30 days",
    });
    p.worktime = ["part", "none"];
    expect(ruleSummaries(p, regions)[1]!.summary).toBe("Part time, not given");
  });

  test("each search has a one-line summary", () => {
    expect(searchSummary(emptySearch("a", "A"))).toBe("No rules: every ad that passes the shared rules");
    const search = {
      ...emptySearch("w", "Warehouse"),
      occupationGroups: { mode: "keepOnly" as const, concepts: [{ id: "a", label: "Lager" }, { id: "b", label: "Truck" }, { id: "c", label: "Terminal" }] },
      title: { require: [], exclude: ["senior", "chef", "lead"] },
      description: { require: ["python"], exclude: ["körkort"] },
    };
    expect(searchSummary(search)).toBe(
      "Occupation groups: only Lager, Truck +1 · title: must not have 3 words · text: must have one of 1 word; must not have 1 word",
    );
    expect(searchSummary({ ...emptySearch("t", "T"), title: { require: ["x"], exclude: [] } })).toBe("Title: must have one of 1 word");
  });

  test("the draft's changed groups and searches, and a stable key whatever the order of fields", () => {
    const saved = { ...emptyProfile(), searches: [emptySearch("a", "A"), emptySearch("b", "B")] };
    const draft = { ...saved, worktime: ["full" as const], repost: { enabled: true, days: 7 } };
    expect([...changedGroups(saved, draft)].sort()).toEqual(["hours", "reposts"]);
    expect(changedGroups(saved, emptyProfile()).size).toBe(0);
    expect(changeCount(saved, draft)).toBe(2);

    const searches = { ...saved, searches: [{ ...emptySearch("a", "A"), title: { require: ["x"], exclude: [] } }, emptySearch("c", "C")] };
    const changes = changedSearches(saved, searches);
    expect([...changes.changed].sort()).toEqual(["a", "c"]);
    expect(changes.removed).toBe(1);
    expect(changeCount(saved, searches)).toBe(3);
    expect(changeCount(saved, { ...saved, searches: [...saved.searches].reverse() })).toBe(1);

    const reordered = Object.fromEntries(Object.entries(saved).reverse()) as typeof saved;
    expect(profileKey(reordered)).toBe(profileKey(saved));
  });

  test("a page number from the address is a whole number from 1", () => {
    expect(pageFrom("3")).toBe(3);
    for (const bad of [undefined, "", "0", "-1", "2.5", "x", "1e9", ["4", "5"]]) expect(pageFrom(bad as string), String(bad)).toBe(bad?.[0] === "4" ? 4 : 1);
  });
});
