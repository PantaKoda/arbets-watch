// Pure helpers for the inbox page: no DOM, no network. Everything here is unit-tested with node --test.
import { WORKTIME } from './logic.js';

export const TABS = Object.freeze([
  { id: 'review', label: 'To review' },
  { id: 'progress', label: 'In progress' },
  { id: 'applied', label: 'Applied' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'filtered', label: 'Filtered out' },
]);

export const MAX_LIST_ITEMS = 100;
export const MAX_KEYWORD = 80;

const STATE_LABELS = Object.freeze({
  pending: 'Fetching details',
  new: 'New',
  triaging: 'Being rated',
  shortlisted: 'Rated',
  rejected: 'Rejected by rating',
  skipped: 'Skipped',
  approved: 'Waiting for papers',
  generating: 'Papers being written',
  ready: 'Papers ready',
  applied: 'Applied',
  filtered: 'Filtered out',
  duplicate: 'Repost',
});

export function stateLabel(state) {
  return STATE_LABELS[state] ?? state;
}

const RATING_LABELS = Object.freeze({ strong: 'Strong match', possible: 'Possible match', no: 'Not a match' });

export function ratingLabel(verdict) {
  return RATING_LABELS[verdict] ?? null;
}

/**
 * The actions offered for an ad in its state, in the order shown; the first is the main one. The server decides in the
 * end (it answers 409 to anything else), this only keeps impossible buttons off the screen.
 */
export function actionsFor(item) {
  const actions = [];
  switch (item.state) {
    case 'new':
    case 'triaging':
    case 'shortlisted':
      actions.push('prepare', 'skip');
      break;
    case 'rejected':
      actions.push('prepare');
      break;
    case 'approved':
      if (item.docStatus === 'failed') actions.push('retry');
      actions.push('applied', 'skip');
      break;
    case 'ready':
      actions.push('applied', 'skip');
      break;
    case 'filtered':
    case 'duplicate':
      if (!item.corrected) actions.push('keep');
      actions.push('prepare');
      break;
    default:
      break;
  }
  if (item.canUndo) actions.push('undo');
  return actions;
}

const ACTION_LABELS = Object.freeze({
  prepare: 'Prepare papers',
  skip: 'Skip',
  undo: 'Undo',
  applied: 'I applied',
  keep: 'Should have been kept',
  retry: 'Try again',
});

export function actionLabel(action) {
  return ACTION_LABELS[action] ?? action;
}

// ---- Profile <-> form --------------------------------------------------------------------------------------

/** One keyword or name per line; blank lines and repeats (ignoring case) dropped. */
export function linesToList(text) {
  const seen = new Set();
  const list = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    const key = line.toLocaleLowerCase('sv-SE');
    if (line && !seen.has(key)) {
      seen.add(key);
      list.push(line);
    }
  }
  return list;
}

export function listToLines(list) {
  return (list ?? []).join('\n');
}

export function worktimeBits(list) {
  let bits = 0;
  for (const value of list ?? []) bits |= WORKTIME[value] ?? 0;
  return bits;
}

export function worktimeList(bits) {
  return ['full', 'part', 'none'].filter((key) => (bits & WORKTIME[key]) !== 0);
}

const CONCEPT_RULES = ['occupationFields', 'occupationGroups', 'employmentTypes', 'durations'];

/** A profile as the form edits it, filled in where the stored one leaves things out. */
export function emptyProfile() {
  return {
    schema: 1,
    places: { allSweden: true, regions: [], municipalities: [] },
    worktime: ['full', 'part', 'none'],
    occupationFields: { mode: 'off', concepts: [] },
    occupationGroups: { mode: 'off', concepts: [] },
    title: { require: [], exclude: [] },
    description: { require: [], exclude: [] },
    excludeEmployers: [],
    dropIfDrivingLicenceRequired: false,
    dropIfExperienceRequired: false,
    employmentTypes: { mode: 'off', concepts: [] },
    durations: { mode: 'off', concepts: [] },
    repost: { enabled: true, days: 30 },
  };
}

/** Takes a stored or imported profile into the form's shape; unknown fields are dropped, missing ones defaulted. */
export function normalizeProfile(input) {
  const base = emptyProfile();
  if (!input || typeof input !== 'object') return base;
  const list = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
  const places = input.places ?? {};
  const profile = {
    ...base,
    places: { allSweden: places.allSweden === true, regions: list(places.regions), municipalities: list(places.municipalities) },
    worktime: Array.isArray(input.worktime) ? list(input.worktime) : base.worktime,
    title: { require: list(input.title?.require), exclude: list(input.title?.exclude) },
    description: { require: list(input.description?.require), exclude: list(input.description?.exclude) },
    excludeEmployers: list(input.excludeEmployers),
    dropIfDrivingLicenceRequired: input.dropIfDrivingLicenceRequired === true,
    dropIfExperienceRequired: input.dropIfExperienceRequired === true,
    repost: {
      enabled: input.repost?.enabled !== false,
      days: Number.isInteger(input.repost?.days) ? input.repost.days : base.repost.days,
    },
  };
  for (const key of CONCEPT_RULES) {
    const rule = input[key] ?? {};
    profile[key] = {
      mode: ['off', 'keepOnly', 'exclude'].includes(rule.mode) ? rule.mode : 'off',
      concepts: Array.isArray(rule.concepts)
        ? rule.concepts.filter((c) => c && typeof c.id === 'string').map((c) => ({ id: c.id, label: typeof c.label === 'string' ? c.label : c.id }))
        : [],
    };
  }
  return profile;
}

/**
 * The same checks the server makes, so the form can point at the problem before sending. Returns a list of messages;
 * empty means the server should accept it (it checks again regardless).
 */
export function profileProblems(profile) {
  const problems = [];
  const p = profile.places;
  if (!p.allSweden && p.regions.length === 0 && p.municipalities.length === 0) problems.push('Choose at least one place.');
  if (profile.worktime.length === 0) problems.push('Choose at least one kind of working hours.');
  const lists = [
    ['Title must contain', profile.title.require],
    ['Title must not contain', profile.title.exclude],
    ['Description must contain', profile.description.require],
    ['Description must not contain', profile.description.exclude],
    ['Employers to exclude', profile.excludeEmployers],
  ];
  for (const [name, list] of lists) {
    if (list.length > MAX_LIST_ITEMS) problems.push(`${name}: at most ${MAX_LIST_ITEMS} lines.`);
    const long = list.find((k) => k.length > MAX_KEYWORD);
    if (long) problems.push(`${name}: “${long.slice(0, 20)}…” is longer than ${MAX_KEYWORD} characters.`);
  }
  for (const key of CONCEPT_RULES) {
    const rule = profile[key];
    if (rule.concepts.length > MAX_LIST_ITEMS) problems.push(`${conceptRuleName(key)}: at most ${MAX_LIST_ITEMS}.`);
    if (rule.mode !== 'off' && rule.concepts.length === 0) problems.push(`${conceptRuleName(key)}: pick at least one, or switch the rule off.`);
  }
  if (profile.repost.enabled && !(profile.repost.days >= 1 && profile.repost.days <= 365)) problems.push('Reposts: the window is 1 to 365 days.');
  return problems;
}

const CONCEPT_NAMES = Object.freeze({
  occupationFields: 'Occupation fields',
  occupationGroups: 'Occupation groups',
  employmentTypes: 'Employment types',
  durations: 'Durations',
});

export function conceptRuleName(key) {
  return CONCEPT_NAMES[key] ?? key;
}

export const CONCEPT_RULE_KEYS = Object.freeze([...CONCEPT_RULES]);

/** Concept IDs as the taxonomy writes them; anything else is refused before it reaches the server. */
export function isConceptId(text) {
  return typeof text === 'string' && /^[0-9A-Za-z_-]{1,40}$/.test(text);
}

/** Adds or removes one concept; the label of an observed concept wins over a hand-typed ID. */
export function toggleConcept(rule, concept, on) {
  const others = rule.concepts.filter((c) => c.id !== concept.id);
  return { ...rule, concepts: on ? [...others, { id: concept.id, label: concept.label || concept.id }] : others };
}

/**
 * The concepts to offer as checkboxes: those seen in recent ads (most common first), then any chosen ones no longer
 * seen, so a saved choice never disappears from the screen.
 */
export function conceptChoices(observed, chosen) {
  const seen = (observed ?? []).map((c) => ({ id: c.id, label: c.label, count: c.count }));
  const ids = new Set(seen.map((c) => c.id));
  for (const c of chosen ?? []) {
    if (!ids.has(c.id)) seen.push({ id: c.id, label: c.label, count: 0 });
  }
  return seen;
}

// ---- Text ----------------------------------------------------------------------------------------------------

export function bytesText(bytes) {
  if (bytes === null || bytes === undefined) return 'unknown';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString('sv-SE', { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

/** “Apply by” text with urgency: today and the next three days are flagged. */
export function deadlineText(iso, nowMs) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const days = Math.floor((ms - nowMs) / 86400000);
  if (ms < nowMs) return { text: 'Deadline passed', urgent: true };
  if (days < 1) return { text: 'Apply today', urgent: true };
  if (days < 4) return { text: `Apply within ${days + 1} days`, urgent: true };
  return { text: `Apply within ${days + 1} days`, urgent: false };
}

/** What “Clear now” will remove, in words, from the server's plan. */
export function planLines(plan) {
  const lines = [];
  const add = (count, text) => {
    if (count > 0) lines.push(`${count.toLocaleString('sv-SE')} ${text}`);
  };
  add(plan.droppedRows, 'filtered-out and repost ads');
  add(plan.rejectedRows, 'rejected or skipped ads');
  add(plan.unpublishedRows, 'ads no longer published, never acted on');
  add(plan.appliedRows, 'old applied ads (the applied log keeps them)');
  add(plan.textsDropped, 'ad texts of decided ads (the rest of each ad stays)');
  add(plan.corrections, 'old “should have been kept” notes');
  return lines;
}

export const RETENTION_FIELDS = Object.freeze([
  ['droppedDays', 'Filtered out and reposts'],
  ['rejectedDays', 'Rejected and skipped'],
  ['unpublishedDays', 'No longer published, never acted on'],
  ['textDays', 'Ad text of decided ads'],
  ['appliedRowDays', 'Applied ads (the applied log stays)'],
  ['correctionDays', '“Should have been kept” notes'],
]);

export function retentionProblems(policy) {
  return RETENTION_FIELDS.filter(([key]) => !(Number.isInteger(policy[key]) && policy[key] >= 1 && policy[key] <= 3650))
    .map(([, label]) => `${label}: 1 to 3650 days.`);
}

/** A file name for the exported rules that sorts by date. */
export function profileFileName(version, nowMs) {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return `arbetswatch-rules-v${version}-${day}.json`;
}
