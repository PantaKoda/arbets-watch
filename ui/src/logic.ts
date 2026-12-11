// Pure helpers: no DOM, no network. Unit-tested in logic.test.ts.
import type {
  BringIn,
  Status,
  CandidateItem, ConceptRule, ConceptRuleKey, KeywordRule, ObservedConcept, Places, Profile, PrunePlan, RetentionPolicy, Search, SearchConceptKey, SharedConceptKey,
} from "./types";

const STOCKHOLM = "Europe/Stockholm";

// ---- Tabs, states and actions ----------------------------------------------------------------------------------

export const TABS = [
  { id: "review", label: "To review" },
  { id: "hidden", label: "Hidden by rating" },
  { id: "progress", label: "Papers" },
  { id: "applied", label: "Applied" },
  { id: "rejected", label: "Skipped" },
  { id: "filtered", label: "Filtered out" },
] as const;

export type TabId = (typeof TABS)[number]["id"];

/** Mirrors the server's tab definitions (States.Tabs), only to say where an ad went after an action. */
const TAB_STATES: Record<Exclude<TabId, "hidden">, string[]> = {
  review: ["new", "triaging", "shortlisted"],
  progress: ["approved", "generating", "ready"],
  applied: ["applied"],
  rejected: ["rejected", "skipped"],
  filtered: ["filtered", "duplicate"],
};

export function tabLabelOf(state: string): string {
  const id = (Object.keys(TAB_STATES) as (keyof typeof TAB_STATES)[]).find((key) => TAB_STATES[key].includes(state));
  return TABS.find((t) => t.id === id)?.label ?? "another list";
}

const STATE_LABELS: Record<string, string> = {
  pending: "Fetching details",
  new: "New",
  triaging: "Being rated",
  shortlisted: "Rated",
  rejected: "Rejected by rating",
  skipped: "Skipped",
  approved: "Waiting for papers",
  generating: "Papers being written",
  ready: "Papers ready",
  applied: "Applied",
  filtered: "Filtered out",
  duplicate: "Repost",
};

export function stateLabel(state: string): string {
  return STATE_LABELS[state] ?? state;
}

const RATING_LABELS: Record<string, string> = { strong: "Strong match", possible: "Possible match", no: "Not a match" };

export function ratingLabel(verdict: string | undefined): string | null {
  return verdict === undefined ? null : (RATING_LABELS[verdict] ?? null);
}

/** "Strong match · 82" when there is a score; the score alone is what sorting and hiding use. */
export function ratingText(item: Pick<CandidateItem, "rating" | "score">): string | null {
  const label = ratingLabel(item.rating);
  if (label === null) return null;
  return item.score === undefined ? label : `${label} · ${item.score}`;
}

export type Action = "prepare" | "skip" | "undo" | "applied" | "keep" | "retry";

/**
 * The one-tap actions offered for an ad in its state, the main one first. The server decides in the end (409 for
 * anything else); this only keeps impossible buttons off the screen. Redo, skip reasons and check labels need input
 * and are offered by the ad's sheet.
 */
export function actionsFor(item: Pick<CandidateItem, "state" | "docStatus" | "corrected" | "canUndo">): Action[] {
  const actions: Action[] = [];
  switch (item.state) {
    case "new":
    case "triaging":
    case "shortlisted":
      actions.push("prepare", "skip", "applied");
      break;
    case "rejected":
    case "skipped":
      actions.push("prepare");
      break;
    case "approved":
      if (item.docStatus === "failed") actions.push("retry");
      actions.push("applied", "skip");
      break;
    case "ready":
      actions.push("applied", "skip");
      break;
    case "filtered":
    case "duplicate":
      if (!item.corrected) actions.push("keep");
      actions.push("prepare");
      break;
    default:
      break;
  }
  if (item.canUndo) actions.push("undo");
  return actions;
}

const ACTION_LABELS: Record<string, string> = {
  prepare: "Prepare papers",
  skip: "Skip",
  undo: "Undo",
  applied: "I applied",
  keep: "Should have been kept",
  retry: "Try again",
  redo: "Redo papers",
  reasons: "Skip reasons",
  check: "Label",
};

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

// ---- Skip reasons, check labels, history ---------------------------------------------------------------------

export const SKIP_REASONS = [
  { id: "wrong_field", label: "Wrong field" },
  { id: "wrong_level", label: "Wrong level" },
  { id: "too_far", label: "Too far" },
  { id: "language", label: "Language" },
  { id: "employer", label: "Employer" },
  { id: "other", label: "Other" },
] as const;

export const MAX_SKIP_NOTE = 300;
export const MAX_REDO_NOTE = 500;
export const MAX_EVENT_NOTE = 500;

export function reasonLabel(id: string): string {
  return SKIP_REASONS.find((r) => r.id === id)?.label ?? id;
}

/** Adds or removes one skip reason, keeping the order the buttons show. */
export function toggleReason(reasons: readonly string[], id: string): string[] {
  const set = new Set(reasons);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  return SKIP_REASONS.map((r) => r.id).filter((r) => set.has(r));
}

export const OWNER_EVENTS = [
  { id: "applied", label: "Applied" },
  { id: "interview", label: "Interview invitation" },
  { id: "rejection", label: "Rejection" },
  { id: "offer", label: "Offer" },
  { id: "no_reply", label: "No reply" },
  { id: "not_applying", label: "Decided not to apply" },
] as const;

const SYSTEM_EVENTS: Record<string, string> = {
  papers_ready: "Papers ready",
  papers_failed: "Papers failed",
  unpublished: "No longer published",
};

export function eventLabel(kind: string): string {
  return OWNER_EVENTS.find((e) => e.id === kind)?.label ?? SYSTEM_EVENTS[kind] ?? kind;
}

const DECISION_LABELS: Record<string, string> = { ...ACTION_LABELS, prepare: "Sent to Prepare papers", skip: "Skipped", applied: "Marked applied" };

export function decisionLabel(action: string): string {
  return DECISION_LABELS[action] ?? action;
}

/** How a stored hiding setting ("off", "no", "below:40") reads. */
export function hideSettingText(setting: string): string {
  if (setting === "off") return "Hiding off";
  if (setting === "no") return "Hiding “no”";
  const below = /^below:(\d{1,3})$/.exec(setting);
  return below ? `Hiding below ${below[1]}` : setting;
}

// ---- Dates (Swedish local time) ----------------------------------------------------------------------------------

const stockholmParts = new Intl.DateTimeFormat("en-US", {
  timeZone: STOCKHOLM, year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const stockholmDay = new Intl.DateTimeFormat("en-US", { timeZone: STOCKHOLM, year: "numeric", month: "numeric", day: "numeric" });

function parts(ms: number, format = stockholmParts): Record<string, string> {
  const found: Record<string, string> = {};
  for (const p of format.formatToParts(ms)) found[p.type] = p.value;
  return found;
}

// A calendar day as a number, so "yesterday" holds across daylight-saving changes.
function dayNumber(ms: number): number {
  const p = parts(ms, stockholmDay);
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / 86400000;
}

/** "Today 14:05", "Yesterday 09:12", "3 Oct", or "3 Oct 2025" for another year. */
export function whenText(iso: string | undefined, nowMs: number): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const local = parts(ms);
  const today = parts(nowMs);
  const days = dayNumber(nowMs) - dayNumber(ms);
  if (days === 0) return `Today ${local.hour}:${local.minute}`;
  if (days === 1) return `Yesterday ${local.hour}:${local.minute}`;
  return local.year === today.year ? `${local.day} ${local.month}` : `${local.day} ${local.month} ${local.year}`;
}

export function ageText(iso: string | undefined, nowMs: number): string {
  if (!iso) return "never";
  const since = Date.parse(iso);
  if (Number.isNaN(since)) return "never";
  const minutes = Math.floor((nowMs - since) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return hours < 48 ? "yesterday" : `${Math.floor(hours / 24)} days ago`;
}

/** Today's date in Sweden as yyyy-MM-dd: the default, and the latest allowed, date of an owner's event. */
export function todayIso(nowMs: number): string {
  const p = parts(nowMs, stockholmDay);
  return `${p.year}-${p.month!.padStart(2, "0")}-${p.day!.padStart(2, "0")}`;
}

/** A yyyy-MM-dd date as "3 Oct 2026"; the date is a calendar day, never shifted by time zones. */
export function dateText(date: string | undefined): string {
  const m = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!m) return "";
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1];
  return `${Number(m[3])} ${month} ${m[1]}`;
}

/** "Apply by" text with urgency: today and the next three days are flagged. */
export function deadlineText(iso: string | undefined | null, nowMs: number): { text: string; urgent: boolean } | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const days = Math.floor((ms - nowMs) / 86400000);
  if (ms < nowMs) return { text: "Deadline passed", urgent: true };
  if (days < 1) return { text: "Apply today", urgent: true };
  if (days < 4) return { text: `Apply within ${days + 1} days`, urgent: true };
  return { text: `Apply within ${days + 1} days`, urgent: false };
}

// ---- Links (only these leave the page) -----------------------------------------------------------------------------

const AD_PAGE = /^https:\/\/(www\.)?arbetsformedlingen\.se\/platsbanken\/annonser\/[0-9]{1,15}\/?$/;
const EMAIL = /^[\p{L}\p{N}.!#$+_'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/u;

export function adLink(url: string | undefined): string | null {
  return typeof url === "string" && AD_PAGE.test(url) ? url : null;
}

export function webLink(text: string | undefined): string | null {
  if (typeof text !== "string") return null;
  try {
    const url = new URL(text);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** A mailto link for a plain address only: "?", "&", "=" and "%" would let an ad add a hidden recipient or body. */
export function mailLink(email: string | undefined, subject?: string): string | null {
  if (typeof email !== "string" || email.length > 254 || !EMAIL.test(email)) return null;
  return subject ? `mailto:${email}?subject=${encodeURIComponent(subject)}` : `mailto:${email}`;
}

// ---- Rules (profile) <-> form ------------------------------------------------------------------------------------

export const MAX_LIST_ITEMS = 100;
export const MAX_KEYWORD = 80;
export const WORKTIMES = [
  { id: "full", label: "Full time" },
  { id: "part", label: "Part time" },
  { id: "none", label: "Not given" },
] as const;

/** One keyword or name per line; blank lines and repeats (ignoring case) dropped. */
export function linesToList(text: string | undefined): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    const key = line.toLocaleLowerCase("sv-SE");
    if (line && !seen.has(key)) {
      seen.add(key);
      list.push(line);
    }
  }
  return list;
}

export function listToLines(list: readonly string[] | undefined): string {
  return (list ?? []).join("\n");
}

/** Toggles one kind of working hours; the last one can't be switched off. */
export function toggleWorktime(list: readonly string[], id: string): string[] {
  const set = new Set(list);
  if (set.has(id)) {
    if (set.size === 1) return [...list];
    set.delete(id);
  } else {
    set.add(id);
  }
  return WORKTIMES.map((w) => w.id).filter((w) => set.has(w));
}

export const CONCEPT_RULE_KEYS: readonly ConceptRuleKey[] = ["occupationFields", "occupationGroups", "employmentTypes", "durations"];
/** Kind of employment: shared by every search. */
export const SHARED_CONCEPT_KEYS: readonly SharedConceptKey[] = ["employmentTypes", "durations"];
/** Kind of job: each search has its own. */
export const SEARCH_CONCEPT_KEYS: readonly SearchConceptKey[] = ["occupationFields", "occupationGroups"];

export const MAX_SEARCHES = 20;
export const MAX_SEARCH_NAME = 60;
/** The name a single rule set from before searches is given (as the server names it). */
export const LEGACY_SEARCH = { id: "my-search", name: "My search" } as const;

const CONCEPT_NAMES: Record<ConceptRuleKey, string> = {
  occupationFields: "Occupation fields",
  occupationGroups: "Occupation groups",
  employmentTypes: "Employment types",
  durations: "Durations",
};

export function conceptRuleName(key: ConceptRuleKey): string {
  return CONCEPT_NAMES[key];
}

const offRule = (): ConceptRule => ({ mode: "off", concepts: [] });

export function emptySearch(id: string, name: string): Search {
  return { id, name, occupationFields: offRule(), occupationGroups: offRule(), title: { require: [], exclude: [] }, description: { require: [], exclude: [] } };
}

export function emptyProfile(): Profile {
  return {
    schema: 2,
    places: { allSweden: true, regions: [], municipalities: [] },
    worktime: ["full", "part", "none"],
    excludeEmployers: [],
    dropIfDrivingLicenceRequired: false,
    dropIfExperienceRequired: false,
    employmentTypes: offRule(),
    durations: offRule(),
    repost: { enabled: true, days: 30 },
    searches: [],
  };
}

type Loose = Record<string, unknown> | undefined;

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function obj(value: unknown): Loose {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function conceptRule(value: unknown): ConceptRule {
  const rule = obj(value) ?? {};
  const mode = rule.mode === "keepOnly" || rule.mode === "exclude" ? rule.mode : "off";
  const concepts = Array.isArray(rule.concepts)
    ? rule.concepts
        .map(obj)
        .filter((c): c is Record<string, unknown> => c !== undefined && typeof c.id === "string")
        .map((c) => ({ id: c.id as string, label: typeof c.label === "string" ? c.label : (c.id as string) }))
    : [];
  return { mode, concepts };
}

function keywordRule(value: unknown): KeywordRule {
  const rule = obj(value);
  return { require: strings(rule?.require), exclude: strings(rule?.exclude) };
}

/** A search from a stored, imported or template object; the ID and name are kept as given (the checks name bad ones). */
export function normalizeSearch(input: unknown, fallbackId = "search", fallbackName = "Search"): Search {
  const s = obj(input) ?? {};
  return {
    id: typeof s.id === "string" ? s.id : fallbackId,
    name: typeof s.name === "string" ? s.name : fallbackName,
    occupationFields: conceptRule(s.occupationFields),
    occupationGroups: conceptRule(s.occupationGroups),
    title: keywordRule(s.title),
    description: keywordRule(s.description),
  };
}

/** Whether a search narrows anything: one with no rules keeps every ad that passes the shared rules. */
export function searchIsEmpty(s: Search): boolean {
  const used = (r: ConceptRule) => r.mode !== "off" || r.concepts.length > 0;
  const words = (r: KeywordRule) => r.require.length > 0 || r.exclude.length > 0;
  return !used(s.occupationFields) && !used(s.occupationGroups) && !words(s.title) && !words(s.description);
}

/**
 * Takes a stored or imported profile into the form's shape; unknown fields are dropped, missing ones defaulted. A
 * schema 1 profile (saved or exported before searches) becomes the same shared rules plus one search, "My search",
 * holding its occupation and word rules, as the server reads it; with no such rules it has no search.
 */
export function normalizeProfile(input: unknown): Profile {
  const base = emptyProfile();
  const p = obj(input);
  if (!p) return base;
  const places = obj(p.places) ?? {};
  const repost = obj(p.repost);
  let searches: Search[];
  if (p.schema === 2 || Array.isArray(p.searches)) {
    searches = (Array.isArray(p.searches) ? p.searches : []).map((s, i) => normalizeSearch(s, `search-${i + 1}`, `Search ${i + 1}`));
  } else {
    const legacy = normalizeSearch({ ...p, id: LEGACY_SEARCH.id, name: LEGACY_SEARCH.name });
    searches = searchIsEmpty(legacy) ? [] : [legacy];
  }
  return {
    ...base,
    places: { allSweden: places.allSweden === true, regions: strings(places.regions), municipalities: strings(places.municipalities) },
    worktime: Array.isArray(p.worktime) ? strings(p.worktime) : base.worktime,
    excludeEmployers: strings(p.excludeEmployers),
    dropIfDrivingLicenceRequired: p.dropIfDrivingLicenceRequired === true,
    dropIfExperienceRequired: p.dropIfExperienceRequired === true,
    employmentTypes: conceptRule(p.employmentTypes),
    durations: conceptRule(p.durations),
    repost: {
      enabled: repost?.enabled !== false,
      days: Number.isInteger(repost?.days) ? (repost!.days as number) : base.repost.days,
    },
    searches,
  };
}

const SEARCH_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A search ID as the server writes them: lower-case letters, digits and "-". */
export function isSearchId(text: string): boolean {
  return SEARCH_ID.test(text);
}

/** A search's address and stored ID from its name: "Python developer" → "python-developer", unique among `taken`. */
export function searchIdFor(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const slug =
    name
      .toLocaleLowerCase("sv-SE")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32)
      .replace(/-+$/, "") || "search";
  if (!used.has(slug)) return slug;
  for (let n = 2; ; n++) {
    if (!used.has(`${slug}-${n}`)) return `${slug}-${n}`;
  }
}

/** A name not yet used (ignoring case): "Warehouse", then "Warehouse 2". */
export function uniqueSearchName(name: string, searches: readonly Search[]): string {
  const taken = new Set(searches.map((s) => s.name.trim().toLocaleLowerCase("sv-SE")));
  const base = name.trim().slice(0, MAX_SEARCH_NAME - 3) || "Search";
  if (!taken.has(base.toLocaleLowerCase("sv-SE"))) return base;
  for (let n = 2; ; n++) {
    const next = `${base} ${n}`;
    if (!taken.has(next.toLocaleLowerCase("sv-SE"))) return next;
  }
}

/** Adds a search with a fresh ID and name; nothing happens past the limit. */
export function addSearch(profile: Profile, search: Search): Profile {
  if (profile.searches.length >= MAX_SEARCHES) return profile;
  const name = uniqueSearchName(search.name, profile.searches);
  const id = searchIdFor(name, profile.searches.map((s) => s.id));
  return { ...profile, searches: [...profile.searches, { ...search, id, name }] };
}

export function updateSearch(profile: Profile, id: string, update: (s: Search) => Search): Profile {
  return { ...profile, searches: profile.searches.map((s) => (s.id === id ? update(s) : s)) };
}

export function removeSearch(profile: Profile, id: string): Profile {
  return { ...profile, searches: profile.searches.filter((s) => s.id !== id) };
}

/** A copy named "… (copy)", added after the others. */
export function duplicateSearch(profile: Profile, id: string): Profile {
  const s = profile.searches.find((x) => x.id === id);
  return s ? addSearch(profile, { ...structuredClone(s), name: `${s.name} (copy)` }) : profile;
}

/** The same checks the server makes, so the form can point at the problem before sending. Empty means acceptable. */
export function profileProblems(profile: Profile): string[] {
  const problems: string[] = [];
  const p = profile.places;
  if (!p.allSweden && p.regions.length === 0 && p.municipalities.length === 0) problems.push("Choose at least one place.");
  if (profile.worktime.length === 0) problems.push("Choose at least one kind of working hours.");
  const lists = (prefix: string, entries: [string, string[]][]) => {
    for (const [name, list] of entries) {
      if (list.length > MAX_LIST_ITEMS) problems.push(`${prefix}${name}: at most ${MAX_LIST_ITEMS} lines.`);
      const long = list.find((k) => k.length > MAX_KEYWORD);
      if (long) problems.push(`${prefix}${name}: “${long.slice(0, 20)}…” is longer than ${MAX_KEYWORD} characters.`);
    }
  };
  const concepts = (prefix: string, rules: [ConceptRuleKey, ConceptRule][]) => {
    for (const [key, rule] of rules) {
      if (rule.concepts.length > MAX_LIST_ITEMS) problems.push(`${prefix}${conceptRuleName(key)}: at most ${MAX_LIST_ITEMS}.`);
      if (rule.mode !== "off" && rule.concepts.length === 0) problems.push(`${prefix}${conceptRuleName(key)}: pick at least one, or switch the rule off.`);
    }
  };
  lists("", [["Employers to exclude", profile.excludeEmployers]]);
  concepts("", SHARED_CONCEPT_KEYS.map((k) => [k, profile[k]]));
  if (profile.repost.enabled && !(profile.repost.days >= 1 && profile.repost.days <= 365)) problems.push("Reposts: the window is 1 to 365 days.");

  if (profile.searches.length > MAX_SEARCHES) problems.push(`At most ${MAX_SEARCHES} searches.`);
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const s of profile.searches) {
    const name = s.name.trim();
    const prefix = `${name || "A search"}: `;
    if (name.length === 0 || name.length > MAX_SEARCH_NAME) problems.push(`Every search needs a name of 1 to ${MAX_SEARCH_NAME} characters.`);
    else if (names.has(name.toLocaleLowerCase("sv-SE"))) problems.push(`Two searches are called “${name}”: give each its own name.`);
    names.add(name.toLocaleLowerCase("sv-SE"));
    if (!SEARCH_ID.test(s.id) || ids.has(s.id)) problems.push(`${prefix}its ID “${s.id.slice(0, 40)}” isn't usable; duplicate the search and remove this one.`);
    ids.add(s.id);
    lists(prefix, [
      ["Title must contain", s.title.require],
      ["Title must not contain", s.title.exclude],
      ["Description must contain", s.description.require],
      ["Description must not contain", s.description.exclude],
    ]);
    concepts(prefix, SEARCH_CONCEPT_KEYS.map((k) => [k, s[k]]));
  }
  return problems;
}

/** Concept IDs as the taxonomy writes them; anything else is refused before it reaches the server. */
export function isConceptId(text: string): boolean {
  return /^[0-9A-Za-z_-]{1,40}$/.test(text);
}

/** Adds or removes one concept; the label of an observed concept wins over a hand-typed ID. */
export function toggleConcept(rule: ConceptRule, concept: { id: string; label?: string }, on: boolean): ConceptRule {
  const others = rule.concepts.filter((c) => c.id !== concept.id);
  return { ...rule, concepts: on ? [...others, { id: concept.id, label: concept.label || concept.id }] : others };
}

/** Concepts seen in recent ads (most common first), then chosen ones no longer seen, so a choice never vanishes. */
export function conceptChoices(observed: readonly ObservedConcept[] | undefined, chosen: readonly { id: string; label: string }[]): ObservedConcept[] {
  const seen = (observed ?? []).map((c) => ({ id: c.id, label: c.label, count: c.count }));
  const ids = new Set(seen.map((c) => c.id));
  for (const c of chosen) {
    if (!ids.has(c.id)) seen.push({ id: c.id, label: c.label, count: 0 });
  }
  return seen;
}

// ---- Places (the rules of PlaceSelection in Core) ------------------------------------------------------------------

export function setAllSweden(places: Places, on: boolean): Places {
  return on ? { allSweden: true, regions: [], municipalities: [] } : { ...places, allSweden: false };
}

/** Selecting a whole region absorbs its single municipalities; selecting municipalities never selects their region. */
export function setRegion(places: Places, region: { id: string; municipalities: { id: string }[] }, on: boolean): Places {
  const inRegion = new Set(region.municipalities.map((m) => m.id));
  return {
    allSweden: false,
    regions: on ? [...new Set([...places.regions, region.id])] : places.regions.filter((id) => id !== region.id),
    municipalities: on ? places.municipalities.filter((id) => !inRegion.has(id)) : places.municipalities,
  };
}

export function setMunicipality(places: Places, id: string, on: boolean): Places {
  return {
    ...places,
    allSweden: false,
    municipalities: on ? [...new Set([...places.municipalities, id])] : places.municipalities.filter((m) => m !== id),
  };
}

export function placeSummary(places: Places, regions: readonly { id: string; label: string; municipalities: { id: string; label: string }[] }[], maxNames = 3): string {
  if (places.allSweden) return "All of Sweden";
  const regionLabels = new Map(regions.map((r) => [r.id, r.label]));
  const municipalityLabels = new Map(regions.flatMap((r) => r.municipalities.map((m) => [m.id, m.label] as const)));
  const sv = (a: string, b: string) => a.localeCompare(b, "sv");
  const names = [
    ...places.municipalities.map((id) => municipalityLabels.get(id) ?? id).sort(sv),
    ...places.regions.map((id) => regionLabels.get(id) ?? id).sort(sv),
  ];
  if (names.length === 0) return "Choose places";
  return names.length <= maxNames ? names.join(", ") : `${names.slice(0, maxNames).join(", ")} +${names.length - maxNames}`;
}

/** A stable text form of a profile, for "has it changed?" and "was this exact profile previewed?". */
export function profileKey(profile: Profile): string {
  const sort = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sort);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((k) => [k, sort((value as Record<string, unknown>)[k])]),
      );
    }
    return value;
  };
  return JSON.stringify(sort(profile));
}

export type RuleGroupId = "places" | "hours" | "employment" | "employers" | "requirements" | "reposts";

export interface RuleSummary {
  id: RuleGroupId;
  label: string;
  summary: string;
  /** The group lets every ad through. */
  off: boolean;
}

type RegionList = readonly { id: string; label: string; municipalities: { id: string; label: string }[] }[];

/** "Göteborg, Mölndal, all of Hallands län", shortened to a few names and a count. */
export function placesText(places: Places, regions: RegionList, maxNames = 4): string {
  if (places.allSweden) return "All of Sweden, and ads without a place";
  const regionLabels = new Map(regions.map((r) => [r.id, r.label]));
  const municipalityLabels = new Map(regions.flatMap((r) => r.municipalities.map((m) => [m.id, m.label] as const)));
  const sv = (a: string, b: string) => a.localeCompare(b, "sv");
  const names = [
    ...places.municipalities.map((id) => municipalityLabels.get(id) ?? id).sort(sv),
    ...places.regions.map((id) => `all of ${regionLabels.get(id) ?? id}`).sort(sv),
  ];
  if (names.length === 0) return "None chosen";
  const shown = names.length <= maxNames ? names : names.slice(0, maxNames - 1);
  const text = shown.join(", ");
  const more = names.length - shown.length;
  return (more > 0 ? `${text} and ${more} more` : text).replace(/^all/, "All");
}

function words(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function wordRuleText(rule: KeywordRule): string {
  const parts: string[] = [];
  if (rule.require.length > 0) parts.push(`must have one of ${words(rule.require.length, "word", "words")}`);
  if (rule.exclude.length > 0) parts.push(`must not have ${words(rule.exclude.length, "word", "words")}`);
  return parts.length === 0 ? "Off" : parts.join("; ").replace(/^m/, "M");
}

function conceptText(key: ConceptRuleKey, rule: ConceptRule, maxNames = 2): string {
  const names = rule.concepts.map((c) => c.label);
  const shown = names.length <= maxNames ? names.join(", ") : `${names.slice(0, maxNames).join(", ")} +${names.length - maxNames}`;
  return `${rule.mode === "keepOnly" ? "only" : "not"} ${shown || conceptRuleName(key).toLowerCase()}`;
}

/** One line on what a search keeps: "Occupation groups: only Lagerpersonal · title: must have one of 3 words". */
export function searchSummary(s: Search): string {
  if (searchIsEmpty(s)) return "No rules: every ad that passes the shared rules";
  const parts: string[] = [];
  for (const key of SEARCH_CONCEPT_KEYS) {
    if (s[key].mode !== "off") parts.push(`${conceptRuleName(key)}: ${conceptText(key, s[key])}`);
  }
  const title = wordRuleText(s.title);
  const description = wordRuleText(s.description);
  if (title !== "Off") parts.push(`title: ${title.toLowerCase()}`);
  if (description !== "Off") parts.push(`text: ${description.toLowerCase()}`);
  return parts.join(" · ").replace(/^t/, "T");
}

/** One line per shared rule group, for the Filters overview. */
export function ruleSummaries(profile: Profile, regions: RegionList): RuleSummary[] {
  const hours = WORKTIMES.filter((w) => profile.worktime.includes(w.id)).map((w) => w.label);
  const employment = SHARED_CONCEPT_KEYS.filter((k) => profile[k].mode !== "off").map((k) => `${conceptRuleName(k)}: ${conceptText(k, profile[k])}`);
  const requirements = [
    profile.dropIfDrivingLicenceRequired ? "a driving licence" : "",
    profile.dropIfExperienceRequired ? "experience" : "",
  ].filter(Boolean);
  return [
    { id: "places", label: "Places", summary: placesText(profile.places, regions), off: profile.places.allSweden },
    {
      id: "hours",
      label: "Working hours",
      summary: hours.length === WORKTIMES.length ? "Any" : hours.join(", ").replace(/(?<=, )\w/g, (c) => c.toLowerCase()),
      off: hours.length === WORKTIMES.length,
    },
    { id: "employment", label: "Employment type and duration", summary: employment.length === 0 ? "Any" : employment.join(" · "), off: employment.length === 0 },
    {
      id: "employers",
      label: "Employers",
      summary: profile.excludeEmployers.length === 0 ? "Off" : `${words(profile.excludeEmployers.length, "employer", "employers")} left out`,
      off: profile.excludeEmployers.length === 0,
    },
    {
      id: "requirements",
      label: "Requirements",
      summary: requirements.length === 0 ? "Off" : `Drop ads that require ${requirements.join(" or ")}`,
      off: requirements.length === 0,
    },
    {
      id: "reposts",
      label: "Reposts",
      summary: profile.repost.enabled ? `Marked when posted again within ${words(profile.repost.days, "day", "days")}` : "Off",
      off: !profile.repost.enabled,
    },
  ];
}

const GROUP_FIELDS: Record<RuleGroupId, readonly (keyof Profile)[]> = {
  places: ["places"],
  hours: ["worktime"],
  employment: ["employmentTypes", "durations"],
  employers: ["excludeEmployers"],
  requirements: ["dropIfDrivingLicenceRequired", "dropIfExperienceRequired"],
  reposts: ["repost"],
};

/** The shared rule groups a draft changes, compared with the saved rules. */
export function changedGroups(saved: Profile, draft: Profile): Set<RuleGroupId> {
  const changed = new Set<RuleGroupId>();
  for (const [group, fields] of Object.entries(GROUP_FIELDS) as [RuleGroupId, readonly (keyof Profile)[]][]) {
    const pick = (p: Profile) => profileKey(Object.fromEntries(fields.map((f) => [f, p[f]])) as unknown as Profile);
    if (pick(saved) !== pick(draft)) changed.add(group);
  }
  return changed;
}

/** The searches a draft adds or changes (by ID), and how many saved ones it removes. */
export function changedSearches(saved: Profile, draft: Profile): { changed: Set<string>; removed: number } {
  const before = new Map(saved.searches.map((s) => [s.id, profileKey(s as unknown as Profile)]));
  const changed = new Set(draft.searches.filter((s) => before.get(s.id) !== profileKey(s as unknown as Profile)).map((s) => s.id));
  const kept = new Set(draft.searches.map((s) => s.id));
  return { changed, removed: saved.searches.filter((s) => !kept.has(s.id)).length };
}

/** How many parts of the rules a draft changes: shared groups, plus searches added, changed or removed. */
export function changeCount(saved: Profile, draft: Profile): number {
  const searches = changedSearches(saved, draft);
  const order = profileKey(saved.searches.map((s) => s.id) as unknown as Profile) !== profileKey(draft.searches.map((s) => s.id) as unknown as Profile);
  const searchChanges = searches.changed.size + searches.removed;
  return changedGroups(saved, draft).size + (searchChanges > 0 ? searchChanges : order ? 1 : 0);
}

/** A page number from the address: whole numbers from 1, anything else is page 1. */
export function pageFrom(value: string | string[] | undefined): number {
  const text = Array.isArray(value) ? value[0] : value;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= 100000 ? n : 1;
}

// ---- Storage ------------------------------------------------------------------------------------------------------

export function bytesText(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "unknown";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString("sv-SE", { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

/** What "Clear now" will remove, in words, from the server's plan. */
export function planLines(plan: PrunePlan): string[] {
  const lines: string[] = [];
  const add = (count: number, text: string) => {
    if (count > 0) lines.push(`${count.toLocaleString("sv-SE")} ${text}`);
  };
  add(plan.droppedRows, "filtered-out and repost ads you never acted on");
  add(plan.unpublishedRows, "ads no longer published that you never acted on");
  add(plan.fingerprints, "old repost fingerprints");
  return lines;
}

export const RETENTION_FIELDS: readonly [keyof RetentionPolicy, string][] = [
  ["droppedDays", "Filtered out and reposts, never acted on"],
  ["unpublishedDays", "No longer published, never acted on"],
];

export function retentionProblems(policy: RetentionPolicy): string[] {
  return RETENTION_FIELDS.filter(([key]) => !(Number.isInteger(policy[key]) && policy[key] >= 1 && policy[key] <= 3650)).map(
    ([, label]) => `${label}: 1 to 3650 days.`,
  );
}

/** A file name for exported rules that sorts by date. */
export function profileFileName(version: number, nowMs: number): string {
  return `arbetswatch-rules-v${version}-${todayIso(nowMs)}.json`;
}

/** ARIA state attributes take "true"/"false", not booleans. */
export function aria(on: boolean): "true" | "false" {
  return on ? "true" : "false";
}

// ---- Bringing in ads ---------------------------------------------------------------------------------------------

/** The most days a preview, re-run or bring-in covers (PipelineApi.MaxDays). */
export const MAX_DAYS = 90;

/** How many ad texts the server reads a minute (PipelineService.DetailsPerPass per one-minute pass). */
export const TEXTS_PER_MINUTE = 25;

/** About how long reading this many texts takes, in words. */
export function readingTime(count: number): string {
  const minutes = Math.ceil(count / TEXTS_PER_MINUTE);
  if (count <= 0) return "";
  if (minutes <= 1) return "about a minute";
  if (minutes < 90) return `about ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return `about ${hours} hours`;
}

export interface BringInView {
  /** Still reading texts, so the page should update itself. */
  active: boolean;
  title: string;
  /** The progress bar: how many of how many. */
  done: number;
  of: number;
  line: string;
  more?: string;
}

/**
 * The progress of a bring-in, in words. The likely matches are read first and are what the person waits for; the rest
 * (which the filters will most likely drop) are read after, for Filtered out. Null when there is nothing to show.
 */
export function bringInView(b: BringIn | undefined, pendingNow: number): BringInView | null {
  const sv = (x: number) => x.toLocaleString("sv-SE");
  if (b && b.left > 0) {
    const others = b.added - b.likely;
    if (b.likelyLeft > 0) {
      return {
        active: true,
        title: `Bringing in ads from the last ${b.days} days`,
        done: b.likely - b.likelyLeft,
        of: b.likely,
        line: `${sv(b.likely - b.likelyLeft)} of ${sv(b.likely)} likely matches read · ${readingTime(b.likelyLeft)} left. Those that pass your filters appear below as they are read.`,
        more: others > 0 ? `Then ${sv(others)} more ${others === 1 ? "ad is" : "ads are"} checked; your filters will most likely drop them, into Filtered out.` : undefined,
      };
    }
    return {
      active: true,
      title: "The likely matches are in",
      done: b.added - b.left,
      of: b.added,
      line: `Checking the other ${sv(b.left)} ${b.left === 1 ? "ad" : "ads"} from the last ${b.days} days (${readingTime(b.left)}); most will go to Filtered out.`,
    };
  }

  if (pendingNow > 0) {
    return {
      active: true,
      title: "Reading new ads",
      done: 0,
      of: 0,
      line: `${sv(pendingNow)} ${pendingNow === 1 ? "ad waits" : "ads wait"} for ${pendingNow === 1 ? "its" : "their"} text to be read; those that pass your filters appear here.`,
    };
  }

  return null;
}

export type ReviewEmpty = "no-filters" | "bringing-in" | "nothing-in" | "caught-up";

/**
 * Why To review is empty: no filters saved yet; ads still being read; filters saved but no ads taken in (saved filters
 * apply to new ads only, so recent ones must be brought in); or everything has been looked at.
 */
export function reviewEmpty(status: Pick<Status, "profileVersion" | "states" | "bringIn">): ReviewEmpty {
  if (status.profileVersion === 0) return "no-filters";
  if ((status.states?.pending ?? 0) > 0 || (status.bringIn?.left ?? 0) > 0) return "bringing-in";
  const taken = Object.entries(status.states ?? {}).reduce((sum, [state, count]) => (state === "pending" ? sum : sum + count), 0);
  return taken === 0 ? "nothing-in" : "caught-up";
}
