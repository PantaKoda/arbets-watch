// Example job searches (templates.json): starting points to try and adapt, not advice. A template is one search:
// occupations and words, without places, working hours or other shared rules. Adding templates adds them as searches,
// each its own, next to the ones the person already has.
import data from "./templates.json";
import { MAX_SEARCHES, SEARCH_CONCEPT_KEYS, addSearch, conceptRuleName, normalizeSearch } from "./logic";
import type { ConceptRule, Profile, Search } from "./types";

export interface FilterTemplate {
  id: string;
  group: string;
  name: string;
  /** One line on what it keeps. */
  keeps: string;
  /** What it deliberately leaves out. */
  leavesOut: string;
  /** The search it adds, named after the template. */
  search: Search;
}

export const TEMPLATE_GROUPS: readonly { id: string; label: string }[] = data.groups;

export const TEMPLATES: readonly FilterTemplate[] = data.templates.map((t) => ({
  id: t.id,
  group: t.group,
  name: t.name,
  keeps: t.keeps,
  leavesOut: t.leavesOut,
  search: normalizeSearch(t.search, t.id, t.name),
}));

const active = (rule: ConceptRule) => rule.mode !== "off" && rule.concepts.length > 0;

/**
 * The person's rules with these templates added, each as a search of its own (a name already taken gets a number).
 * Shared rules and the searches they have stay as they are. Templates past the limit of searches are not added.
 */
export function addTemplates(current: Profile, templates: readonly FilterTemplate[]): { profile: Profile; added: number } {
  let profile = current;
  let added = 0;
  for (const t of templates) {
    if (profile.searches.length >= MAX_SEARCHES) break;
    profile = addSearch(profile, structuredClone(t.search));
    added += 1;
  }
  return { profile, added };
}

/** A template tried on its own: the person's shared rules with this one search, for Try it. */
export function tryTemplate(current: Profile, template: FilterTemplate): Profile {
  return { ...current, searches: [structuredClone(template.search)] };
}

function list(items: readonly string[], max = 5): string {
  const shown = items.slice(0, max).map((i) => `“${i}”`);
  return items.length > max ? `${shown.join(", ")} and ${items.length - max} more` : shown.join(", ");
}

/** A search's rules in short lines, for a template card. */
export function templateSummary(template: FilterTemplate): string[] {
  const t = template.search;
  const lines: string[] = [];
  for (const key of SEARCH_CONCEPT_KEYS) {
    const rule = t[key];
    if (!active(rule)) continue;
    const names = rule.concepts.map((c) => c.label);
    const shown = names.slice(0, 4).join(", ") + (names.length > 4 ? ` and ${names.length - 4} more` : "");
    lines.push(`${conceptRuleName(key)}: ${rule.mode === "keepOnly" ? "only" : "not"} ${shown}`);
  }
  if (t.title.require.length > 0) lines.push(`Title contains one of: ${list(t.title.require)}`);
  if (t.title.exclude.length > 0) lines.push(`Title must not contain: ${list(t.title.exclude)}`);
  if (t.description.require.length > 0) lines.push(`Text contains one of: ${list(t.description.require)}`);
  if (t.description.exclude.length > 0) lines.push(`Text must not contain: ${list(t.description.exclude)}`);
  return lines;
}
