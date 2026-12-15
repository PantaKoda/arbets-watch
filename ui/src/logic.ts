// Pure helpers: no DOM, no network. Unit-tested in logic.test.ts.
import type {
  BringIn,
  Status,
  CandidateItem, Places, Profile, PrunePlan, RetentionPolicy,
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

export const WORKTIMES = [
  { id: "full", label: "Full time" },
  { id: "part", label: "Part time" },
  { id: "none", label: "Not given" },
] as const;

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

export function emptyProfile(): Profile {
  return {
    schema: 2,
    places: { allSweden: true, regions: [], municipalities: [] },
    worktime: ["full", "part", "none"],
  };
}

type Loose = Record<string, unknown> | undefined;

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function obj(value: unknown): Loose {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/**
 * Takes a stored or imported profile into the hard-filter shape (places and working hours only). Older schema 1 and
 * schema 2 profiles with legacy soft-filter fields are read safely without losing their places or working hours.
 */
export function normalizeProfile(input: unknown): Profile {
  const base = emptyProfile();
  const p = obj(input);
  if (!p) return base;
  const places = obj(p.places) ?? {};
  return {
    schema: 2,
    places: { allSweden: places.allSweden === true, regions: strings(places.regions), municipalities: strings(places.municipalities) },
    worktime: Array.isArray(p.worktime) ? strings(p.worktime) : base.worktime,
  };
}

/** The same checks the server makes, so the form can point at the problem before sending. Empty means acceptable. */
export function profileProblems(profile: Profile): string[] {
  const problems: string[] = [];
  const p = profile.places;
  if (!p.allSweden && p.regions.length === 0 && p.municipalities.length === 0) problems.push("Choose at least one place.");
  if (profile.worktime.length === 0) problems.push("Choose at least one kind of working hours.");
  return problems;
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

export type RuleGroupId = "places" | "hours";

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

/** One line per hard filter, for the Filters screen and Preview. */
export function ruleSummaries(profile: Profile, regions: RegionList): RuleSummary[] {
  const hours = WORKTIMES.filter((w) => profile.worktime.includes(w.id)).map((w) => w.label);
  return [
    { id: "places", label: "Places", summary: placesText(profile.places, regions), off: profile.places.allSweden },
    {
      id: "hours",
      label: "Working hours",
      summary: hours.length === WORKTIMES.length ? "Any" : hours.join(", ").replace(/(?<=, )\w/g, (c) => c.toLowerCase()),
      off: hours.length === WORKTIMES.length,
    },
  ];
}

const GROUP_FIELDS: Record<RuleGroupId, readonly (keyof Profile)[]> = {
  places: ["places"],
  hours: ["worktime"],
};

/** The hard filter groups a draft changes, compared with the saved rules. */
export function changedGroups(saved: Profile, draft: Profile): Set<RuleGroupId> {
  const changed = new Set<RuleGroupId>();
  for (const [group, fields] of Object.entries(GROUP_FIELDS) as [RuleGroupId, readonly (keyof Profile)[]][]) {
    const pick = (p: Profile) => profileKey(Object.fromEntries(fields.map((f) => [f, p[f]])) as unknown as Profile);
    if (pick(saved) !== pick(draft)) changed.add(group);
  }
  return changed;
}

/** How many filter groups a draft changes. */
export function changeCount(saved: Profile, draft: Profile): number {
  return changedGroups(saved, draft).size;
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
