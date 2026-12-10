// Pure helpers: no DOM, no network. Unit-tested in logic.test.ts.
import type { CandidateItem, ConceptRule, ConceptRuleKey, ObservedConcept, Places, Profile, PrunePlan, RetentionPolicy } from "./types";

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
  review: ["new", "triaging", "shortlisted", "pending"],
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

const CONCEPT_NAMES: Record<ConceptRuleKey, string> = {
  occupationFields: "Occupation fields",
  occupationGroups: "Occupation groups",
  employmentTypes: "Employment types",
  durations: "Durations",
};

export function conceptRuleName(key: ConceptRuleKey): string {
  return CONCEPT_NAMES[key];
}

export function emptyProfile(): Profile {
  return {
    schema: 1,
    places: { allSweden: true, regions: [], municipalities: [] },
    worktime: ["full", "part", "none"],
    occupationFields: { mode: "off", concepts: [] },
    occupationGroups: { mode: "off", concepts: [] },
    title: { require: [], exclude: [] },
    description: { require: [], exclude: [] },
    excludeEmployers: [],
    dropIfDrivingLicenceRequired: false,
    dropIfExperienceRequired: false,
    employmentTypes: { mode: "off", concepts: [] },
    durations: { mode: "off", concepts: [] },
    repost: { enabled: true, days: 30 },
  };
}

type Loose = Record<string, unknown> | undefined;

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function obj(value: unknown): Loose {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Takes a stored or imported profile into the form's shape; unknown fields are dropped, missing ones defaulted. */
export function normalizeProfile(input: unknown): Profile {
  const base = emptyProfile();
  const p = obj(input);
  if (!p) return base;
  const places = obj(p.places) ?? {};
  const title = obj(p.title);
  const description = obj(p.description);
  const repost = obj(p.repost);
  const profile: Profile = {
    ...base,
    places: { allSweden: places.allSweden === true, regions: strings(places.regions), municipalities: strings(places.municipalities) },
    worktime: Array.isArray(p.worktime) ? strings(p.worktime) : base.worktime,
    title: { require: strings(title?.require), exclude: strings(title?.exclude) },
    description: { require: strings(description?.require), exclude: strings(description?.exclude) },
    excludeEmployers: strings(p.excludeEmployers),
    dropIfDrivingLicenceRequired: p.dropIfDrivingLicenceRequired === true,
    dropIfExperienceRequired: p.dropIfExperienceRequired === true,
    repost: {
      enabled: repost?.enabled !== false,
      days: Number.isInteger(repost?.days) ? (repost!.days as number) : base.repost.days,
    },
  };
  for (const key of CONCEPT_RULE_KEYS) {
    const rule = obj(p[key]) ?? {};
    const mode = rule.mode === "keepOnly" || rule.mode === "exclude" ? rule.mode : "off";
    const concepts = Array.isArray(rule.concepts)
      ? rule.concepts
          .map(obj)
          .filter((c): c is Record<string, unknown> => c !== undefined && typeof c.id === "string")
          .map((c) => ({ id: c.id as string, label: typeof c.label === "string" ? c.label : (c.id as string) }))
      : [];
    profile[key] = { mode, concepts };
  }
  return profile;
}

/** The same checks the server makes, so the form can point at the problem before sending. Empty means acceptable. */
export function profileProblems(profile: Profile): string[] {
  const problems: string[] = [];
  const p = profile.places;
  if (!p.allSweden && p.regions.length === 0 && p.municipalities.length === 0) problems.push("Choose at least one place.");
  if (profile.worktime.length === 0) problems.push("Choose at least one kind of working hours.");
  const lists: [string, string[]][] = [
    ["Title must contain", profile.title.require],
    ["Title must not contain", profile.title.exclude],
    ["Description must contain", profile.description.require],
    ["Description must not contain", profile.description.exclude],
    ["Employers to exclude", profile.excludeEmployers],
  ];
  for (const [name, list] of lists) {
    if (list.length > MAX_LIST_ITEMS) problems.push(`${name}: at most ${MAX_LIST_ITEMS} lines.`);
    const long = list.find((k) => k.length > MAX_KEYWORD);
    if (long) problems.push(`${name}: “${long.slice(0, 20)}…” is longer than ${MAX_KEYWORD} characters.`);
  }
  for (const key of CONCEPT_RULE_KEYS) {
    const rule = profile[key];
    if (rule.concepts.length > MAX_LIST_ITEMS) problems.push(`${conceptRuleName(key)}: at most ${MAX_LIST_ITEMS}.`);
    if (rule.mode !== "off" && rule.concepts.length === 0) problems.push(`${conceptRuleName(key)}: pick at least one, or switch the rule off.`);
  }
  if (profile.repost.enabled && !(profile.repost.days >= 1 && profile.repost.days <= 365)) problems.push("Reposts: the window is 1 to 365 days.");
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

export type RuleGroupId = "places" | "hours" | "title" | "description" | "employers" | "requirements" | "occupations" | "reposts";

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

function wordRule(rule: { require: string[]; exclude: string[] }): string {
  const parts: string[] = [];
  if (rule.require.length > 0) parts.push(`must have one of ${words(rule.require.length, "word", "words")}`);
  if (rule.exclude.length > 0) parts.push(`must not have ${words(rule.exclude.length, "word", "words")}`);
  return parts.length === 0 ? "Off" : parts.join("; ").replace(/^m/, "M");
}

/** One line per rule group, for the Filters overview. */
export function ruleSummaries(profile: Profile, regions: RegionList): RuleSummary[] {
  const hours = WORKTIMES.filter((w) => profile.worktime.includes(w.id)).map((w) => w.label);
  const concepts = CONCEPT_RULE_KEYS.filter((k) => profile[k].mode !== "off").map(
    (k) => `${conceptRuleName(k)}: ${profile[k].mode === "keepOnly" ? "keep only" : "drop"} ${profile[k].concepts.length}`,
  );
  const requirements = [
    profile.dropIfDrivingLicenceRequired ? "a driving licence" : "",
    profile.dropIfExperienceRequired ? "experience" : "",
  ].filter(Boolean);
  const title = wordRule(profile.title);
  const description = wordRule(profile.description);
  return [
    { id: "places", label: "Places", summary: placesText(profile.places, regions), off: profile.places.allSweden },
    {
      id: "hours",
      label: "Working hours",
      summary: hours.length === WORKTIMES.length ? "Any" : hours.join(", ").replace(/(?<=, )\w/g, (c) => c.toLowerCase()),
      off: hours.length === WORKTIMES.length,
    },
    { id: "title", label: "Title words", summary: title, off: title === "Off" },
    { id: "description", label: "Description words", summary: description, off: description === "Off" },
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
    { id: "occupations", label: "Occupations and employment", summary: concepts.length === 0 ? "Off" : concepts.join(" · "), off: concepts.length === 0 },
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
  title: ["title"],
  description: ["description"],
  employers: ["excludeEmployers"],
  requirements: ["dropIfDrivingLicenceRequired", "dropIfExperienceRequired"],
  occupations: ["occupationFields", "occupationGroups", "employmentTypes", "durations"],
  reposts: ["repost"],
};

/** The rule groups a draft changes, compared with the saved rules. */
export function changedGroups(saved: Profile, draft: Profile): Set<RuleGroupId> {
  const changed = new Set<RuleGroupId>();
  for (const [group, fields] of Object.entries(GROUP_FIELDS) as [RuleGroupId, readonly (keyof Profile)[]][]) {
    const pick = (p: Profile) => profileKey(Object.fromEntries(fields.map((f) => [f, p[f]])) as unknown as Profile);
    if (pick(saved) !== pick(draft)) changed.add(group);
  }
  return changed;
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
