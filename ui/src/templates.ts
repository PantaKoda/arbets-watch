// Example filter sets (templates.json): starting points to try and adapt, not advice. A template is a rules file without
// places and working hours; it sets occupations and words, and everything else stays as the person has it.
import data from "./templates.json";
import { CONCEPT_RULE_KEYS, conceptRuleName, normalizeProfile } from "./logic";
import type { ConceptRule, Profile } from "./types";

export interface FilterTemplate {
  id: string;
  group: string;
  name: string;
  /** One line on what it keeps. */
  keeps: string;
  /** What it deliberately leaves out. */
  leavesOut: string;
  /** Its rules as a full profile; the places and working hours in it are defaults and never used. */
  rules: Profile;
}

export const TEMPLATE_GROUPS: readonly { id: string; label: string }[] = data.groups;

export const TEMPLATES: readonly FilterTemplate[] = data.templates.map((t) => ({
  id: t.id,
  group: t.group,
  name: t.name,
  keeps: t.keeps,
  leavesOut: t.leavesOut,
  rules: normalizeProfile(t.rules),
}));

export type TemplateMode = "replace" | "add";

const active = (rule: ConceptRule) => rule.mode !== "off" && rule.concepts.length > 0;

/** Whether loading a template would touch rules the person already has: then they choose to replace or add. */
export function hasOwnWordOrOccupationRules(p: Profile): boolean {
  return active(p.occupationFields) || active(p.occupationGroups) || [p.title, p.description].some((w) => w.require.length > 0 || w.exclude.length > 0);
}

function unionWords(a: readonly string[], b: readonly string[]): string[] {
  const seen = new Set(a.map((w) => w.toLocaleLowerCase("sv")));
  return [...a, ...b.filter((w) => !seen.has(w.toLocaleLowerCase("sv")))];
}

function unionConcepts(mine: ConceptRule, theirs: ConceptRule): ConceptRule {
  if (!active(theirs)) return mine;
  if (!active(mine) || mine.mode !== theirs.mode) return theirs;
  const ids = new Set(mine.concepts.map((c) => c.id));
  return { mode: mine.mode, concepts: [...mine.concepts, ...theirs.concepts.filter((c) => !ids.has(c.id))] };
}

/**
 * The person's rules with a template loaded. Replace: the template's occupation fields and groups and its words take
 * the place of theirs. Add: the lists are combined (for an occupation rule in the other mode, the template's is used).
 * Either way places, working hours, employers, requirements and reposts stay as they were, and so do employment type
 * and duration unless the template sets them.
 */
export function applyTemplate(current: Profile, template: FilterTemplate, mode: TemplateMode): Profile {
  const t = template.rules;
  if (mode === "replace") {
    return {
      ...current,
      occupationFields: t.occupationFields,
      occupationGroups: t.occupationGroups,
      employmentTypes: active(t.employmentTypes) ? t.employmentTypes : current.employmentTypes,
      durations: active(t.durations) ? t.durations : current.durations,
      title: t.title,
      description: t.description,
    };
  }
  const next: Profile = {
    ...current,
    title: { require: unionWords(current.title.require, t.title.require), exclude: unionWords(current.title.exclude, t.title.exclude) },
    description: {
      require: unionWords(current.description.require, t.description.require),
      exclude: unionWords(current.description.exclude, t.description.exclude),
    },
  };
  for (const key of CONCEPT_RULE_KEYS) next[key] = unionConcepts(current[key], t[key]);
  return next;
}

function list(items: readonly string[], max = 5): string {
  const shown = items.slice(0, max).map((i) => `“${i}”`);
  return items.length > max ? `${shown.join(", ")} and ${items.length - max} more` : shown.join(", ");
}

/** A template's rules in short lines, for its card. */
export function templateSummary(template: FilterTemplate): string[] {
  const t = template.rules;
  const lines: string[] = [];
  for (const key of CONCEPT_RULE_KEYS) {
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
