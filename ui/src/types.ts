// Shapes of the server's JSON. The server leaves out null fields, so anything that can be null is optional here.
// Everything in these objects is untrusted text: render it as text only.

export interface Concept {
  id: string;
  label: string;
}

export interface CandidateItem {
  id: string;
  state: string;
  headline: string;
  /** The title in English, when translation is on and DeepL has given one. */
  headlineEnglish?: string;
  employer?: string;
  place?: string;
  worktime?: string;
  publishedUtc?: string;
  deadlineUtc?: string;
  url?: string;
  rating?: string;
  score?: number;
  ratingReason?: string;
  ratingGaps: string[];
  ratingModel?: string;
  decisionRule?: string;
  decisionRuleName?: string;
  decisionReason?: string;
  duplicateOf?: string;
  corrected: boolean;
  docStatus?: string;
  docFolder?: string;
  docNote?: string;
  appliedUtc?: string;
  unpublished: boolean;
  canUndo: boolean;
  stateUtc: string;
  redoNote?: string;
  checkLabel?: string;
  /** The searches this ad passed when it was decided (all of them). */
  matchedSearches?: SearchMatch[];
}

export interface CandidatePage {
  items: CandidateItem[];
  more: boolean;
}

export interface HowToApply {
  url?: string;
  email?: string;
  reference?: string;
  information?: string;
  other?: string;
  viaPlatsbanken: boolean;
}

export interface RatingRecord {
  ratedUtc: string;
  verdict: string;
  score: number;
  reason: string;
  gaps: string[];
  model: string;
  preferenceVersion: number;
}

export interface DecisionRecord {
  id: number;
  decidedUtc: string;
  action: string;
  from: string;
  to: string;
  reasons: string[];
  note?: string;
  hideSetting: string;
}

export interface AppEvent {
  id: number;
  kind: string;
  source: "owner" | "system";
  date?: string;
  atUtc?: string;
  note?: string;
  createdUtc: string;
}

export interface Requirement {
  category: string;
  label: string;
  required: boolean;
}

export interface CandidateDetail {
  item: CandidateItem;
  orgNumber?: string;
  occupation?: Concept;
  occupationGroup?: Concept;
  occupationField?: Concept;
  employmentType?: Concept;
  duration?: Concept;
  drivingLicenceRequired?: boolean;
  experienceRequired?: boolean;
  detailsStatus: string;
  description?: string;
  requirements: Requirement[];
  textDropped: boolean;
  origin: string;
  howToApply?: HowToApply;
  ratings: RatingRecord[];
  decisions: DecisionRecord[];
  events: AppEvent[];
}

export interface ActionAnswer {
  result: string;
  item?: CandidateItem;
}

export interface Status {
  tabs: Record<string, number>;
  states: Record<string, number>;
  lastRefreshUtc?: string;
  pcLastSeenUtc?: string;
  hideMode: string;
  followUps: number;
  checkDue: boolean;
  profileVersion: number;
  lowDisk: boolean;
  freeBytes?: number;
  lastExportUtc?: string;
  unexportedChanges: boolean;
  workers: Record<string, string | undefined>;
  /** The last bring-in (a re-run, alone or with a save) and how many of its ads still wait for their text. */
  bringIn?: BringIn;
  /** English by DeepL: whether a key is set on the server (never the key), what is translated, and DeepL's state. */
  translation?: TranslationState;
}

export type TranslationMode = "off" | "titles" | "all";

export interface TranslationState {
  available: boolean;
  mode: TranslationMode;
  /** none (no key), ready, paused, quota (this month's characters are used up) or invalid (the key was refused). */
  health: string;
}

/** The English setting, with this month's DeepL characters when DeepL says. */
export interface TranslationSetting extends TranslationState {
  usage?: { used: number; limit: number };
}

/** An opened ad's description in English, or why the Swedish shows. */
export interface TextAnswer {
  status: "translated" | "english" | "off" | "unavailable" | "quota" | "failed" | "notext";
  text?: string;
  headline?: string;
}

export interface BringIn {
  startedUtc: string;
  days: number;
  changed: number;
  added: number;
  /** Taken in ads the mirror's facts say would be kept (or can't tell): their texts are read first. */
  likely: number;
  left: number;
  likelyLeft: number;
}

/** What saving (with a bring-in) or a re-run answers. */
export interface BringInAnswer {
  changed: number;
  added: number;
  likely: number;
  startedUtc: string;
}

export type HideMode = "off" | "no" | "below";

export interface Settings {
  hideMode: HideMode;
  hideBelowScore: number;
  noReplyWeeks: number;
}

export interface WhatIf {
  setting: string;
  prepared: number;
  rated: number;
  wouldHide: number;
  items: { id: string; headline: string; employer?: string; verdict: string; score: number }[];
}

export interface Preferences {
  version: number;
  savedUtc?: string;
  wants: string;
  avoids: string;
  dealBreakers: string;
  maxLength: number;
}

export interface PreferenceVersion {
  version: number;
  savedUtc: string;
  wants: string;
  avoids: string;
  dealBreakers: string;
  note?: string;
}

export interface Check {
  due: boolean;
  lastCheckUtc?: string;
  hidden: number;
  items: CandidateItem[];
}

export interface FollowUp {
  id: string;
  headline: string;
  employer?: string;
  applied: string;
}

export interface FollowUps {
  weeks: number;
  items: FollowUp[];
}

export interface RetentionPolicy {
  droppedDays: number;
  unpublishedDays: number;
}

export interface PrunePlan {
  droppedRows: number;
  unpublishedRows: number;
  fingerprints: number;
  heldBackUnexported: number;
}

export interface Storage {
  cacheBytes?: number;
  pipelineBytes?: number;
  pipelineSchema: string;
  logBytes?: number;
  freeBytes?: number;
  minFreeBytes: number;
  lowDisk: boolean;
  lastExportUtc?: string;
  lastExportBytes?: number;
  unexportedChanges: boolean;
  lastPruneUtc?: string;
  rows: Record<string, number>;
  retention: RetentionPolicy;
  cacheAds: number;
}

export interface PlaceRegion {
  id: string;
  label: string;
  municipalities: Concept[];
}

export type ConceptMode = "off" | "keepOnly" | "exclude";

export interface ConceptRule {
  mode: ConceptMode;
  concepts: Concept[];
}

/** The concept rules shared by every search (kind of employment) and those each search has (kind of job). */
export type SharedConceptKey = "employmentTypes" | "durations";
export type SearchConceptKey = "occupationFields" | "occupationGroups";
export type ConceptRuleKey = SharedConceptKey | SearchConceptKey;

export interface KeywordRule {
  require: string[];
  exclude: string[];
}

/** One job search: what kind of job, by occupation and words. An ad is kept when it passes the shared rules and any search. */
export interface Search {
  id: string;
  name: string;
  occupationFields: ConceptRule;
  occupationGroups: ConceptRule;
  title: KeywordRule;
  description: KeywordRule;
}

export interface SearchMatch {
  id: string;
  name: string;
}

export interface Places {
  allSweden: boolean;
  regions: string[];
  municipalities: string[];
}

export interface Profile {
  schema: 2;
  places: Places;
  worktime: string[];
  excludeEmployers: string[];
  dropIfDrivingLicenceRequired: boolean;
  dropIfExperienceRequired: boolean;
  employmentTypes: ConceptRule;
  durations: ConceptRule;
  repost: { enabled: boolean; days: number };
  searches: Search[];
}

export interface ProfileAnswer {
  version: number;
  savedUtc?: string;
  profile?: unknown;
  rules: { id: string; name: string }[];
}

export interface ObservedConcept extends Concept {
  count: number;
}

export interface PreviewSample {
  id: string;
  headline: string;
  employer?: string;
  place?: string;
  rule: string;
  ruleName: string;
  reason: string;
}

export interface RuleCount {
  rule: string;
  name: string;
  count: number;
}

export interface Preview {
  days: number;
  evaluated: number;
  kept: number;
  dropped: number;
  duplicates: number;
  perRule: RuleCount[];
  wouldChange: number;
  alreadyHandled: number;
  awaitingDetails: number;
  notYetCandidates: number;
  keptSamples: PreviewSample[];
  droppedSamples: PreviewSample[];
  earlier: { ads: number; kept: number; perRule: RuleCount[]; droppedSamples: PreviewSample[] };
  /** Every ad of the period, each once: what saving and re-running keeps. `unsure` of the kept pass only on rules not checked yet. */
  total: {
    ads: number;
    kept: number;
    unsure: number;
    dropped: number;
    duplicates: number;
    perRule: RuleCount[];
    perSearch: { id: string; name: string; kept: number }[];
    factsUnknown: number;
    textUnknown: number;
    keptSamples: PreviewSample[];
  };
}
