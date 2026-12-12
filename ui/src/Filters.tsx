// Filters: the hard rules that decide which new ads enter the pipeline. Shared rules (places, hours, employment,
// employers, requirements, reposts) apply to every ad; then one or more searches, each with its own occupations and
// words: an ad is kept when it passes the shared rules and any one search. The overview lists both; each shared group
// and each search has a page of its own. All pages edit one draft (rules.ts): an "unsaved changes" bar leads to
// Preview, which tests the draft on recent ads, and only a previewed draft can be saved.
import type { JSX } from "@solidjs/web";
import { useLocation, useNavigate, useParams } from "@solidjs/router";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger,
} from "@ui-sdk/solid/alert-dialog";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible";
import { For, Show, createMemo, createSignal, onSettled } from "solid-js";
import { ApiError, api } from "./api";
import { Banners } from "./Banners";
import { Icon, type IconName } from "./Icon";
import {
  MAX_KEYWORD, MAX_LIST_ITEMS, MAX_SEARCHES, MAX_SEARCH_NAME, SEARCH_CONCEPT_KEYS, SHARED_CONCEPT_KEYS, WORKTIMES, addSearch, aria, changeCount,
  changedGroups, changedSearches, conceptChoices, conceptRuleName, duplicateSearch, emptySearch, isConceptId, linesToList, listToLines, normalizeProfile,
  placesText, profileFileName, profileKey, profileProblems, removeSearch, ruleSummaries, searchSummary, setAllSweden, setMunicipality, setRegion,
  toggleConcept, toggleWorktime, updateSearch, whenText, wordRuleText, type RuleGroupId,
  readingTime,
  MAX_DAYS,
} from "./logic";
import { to } from "./nav";
import { helpHref } from "./Help";
import { Callout, EmptyState, Facts, Load, PageHeader, Section } from "./Page";
import { RulesContext, draftSaved, preview, previewDays, setPreview, setPreviewDays, templatesChosen, useRules, type Rules } from "./rules";
import { failed, formVersion, now, reloadForms, say } from "./state";
import type { BringInAnswer, ConceptMode, ConceptRule, ConceptRuleKey, ObservedConcept, PlaceRegion, Places, Preview, PreviewSample, ProfileAnswer, RuleCount, Search } from "./types";

const MAX_IMPORT_BYTES = 64 * 1024;

/** The shared rule groups, in the order the rules run. */
export const GROUPS: readonly { id: RuleGroupId; icon: IconName; path: string }[] = [
  { id: "places", icon: "map", path: to("/filters/places") },
  { id: "hours", icon: "clock", path: to("/filters/hours") },
  { id: "employment", icon: "briefcase", path: to("/filters/employment") },
  { id: "employers", icon: "building", path: to("/filters/employers") },
  { id: "requirements", icon: "badge", path: to("/filters/requirements") },
  { id: "reposts", icon: "repeat", path: to("/filters/reposts") },
];

/** A search's page, and the pages of its parts. */
export const searchPath = (id: string, part?: SearchPart) => to(`/filters/searches/${encodeURIComponent(id)}${part ? `/${part}` : ""}`);

export type SearchPart = "occupations" | "title" | "description";

const SEARCH_PARTS: readonly { id: SearchPart; label: string; icon: IconName }[] = [
  { id: "occupations", label: "Occupations", icon: "briefcase" },
  { id: "title", label: "Title words", icon: "text" },
  { id: "description", label: "Description words", icon: "papers" },
];

/** Loads the saved rules and the places once for every Filters page, and shows the unsaved-changes bar. */
export function FiltersLayout(props: { children?: JSX.Element }) {
  const loaded = createMemo(async () => {
    formVersion();
    const [answer, regions] = await Promise.all([api<ProfileAnswer>("/api/pipeline/profile"), api<PlaceRegion[]>("/api/places")]);
    return { answer, regions };
  });
  return (
    <Load rows={5} label="Loading the filters…">
      <RulesContext value={loaded}>
        <div class="filters">
          {props.children}
          <UnsavedBar />
        </div>
      </RulesContext>
    </Load>
  );
}

function UnsavedBar() {
  const rules = useRules();
  const location = useLocation();
  const navigate = useNavigate();
  const [saving, setSaving] = createSignal(false);
  const path = () => location.pathname.replace(/\/$/, "");
  // The Preview page has its own save step; the Templates page shows its own bar while templates are ticked.
  const hidden = () => path() === to("/filters/preview") || (path() === to("/filters/templates") && templatesChosen().size > 0);
  const changed = () => changeCount(rules.saved(), rules.current());
  const problems = () => profileProblems(rules.current());

  const saveNow = async () => {
    if (problems().length > 0 || saving()) return;
    setSaving(true);
    try {
      const days = previewDays();
      const answer = await api<{ version: number; bringIn?: BringInAnswer }>("/api/pipeline/profile", {
        profile: rules.current(),
        baseVersion: rules.version(),
        bringInDays: days,
      });
      draftSaved();
      reloadForms();
      const b = answer.bringIn;
      say(
        b && b.added + b.changed > 0
          ? `Saved filters (v${answer.version}). Bringing in ads from the last ${days} days.`
          : `Saved filters (v${answer.version}).`,
      );
      navigate(to("/review"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) say(error.message, { error: true });
      else failed(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Show when={rules.dirty() && !hidden()}>
      <div class="unsaved-bar" role="region" aria-label="Unsaved changes">
        <div class="container unsaved-inner">
          <p>
            <strong>Unsaved changes</strong>
            <span class="muted"> · {changed() === 1 ? "1 part of the rules" : `${changed()} parts of the rules`} changed.</span>
          </p>
          <div class="actions">
            <button type="button" class="button quiet" disabled={saving()} onClick={() => rules.discard()}>
              Discard
            </button>
            <a class="button" href={to("/filters/preview")}>
              Preview
            </a>
            <button type="button" class="button primary" disabled={problems().length > 0 || saving()} onClick={saveNow}>
              <Icon name="check" size={16} />
              {saving() ? "Saving…" : "Save and show ads"}
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}

function versionLine(rules: Rules): string {
  const answer = rules.loaded().answer;
  return answer.version === 0 ? "Not saved yet: pick places, hours or a job search below and click Save." : `Saved as version ${answer.version}, ${whenText(answer.savedUtc, now())}.`;
}

const OPTIONAL_GROUPS: readonly RuleGroupId[] = ["employment", "employers", "requirements", "reposts"];

export function FiltersOverview() {
  const rules = useRules();
  const navigate = useNavigate();
  const [quickTerm, setQuickTerm] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const summaries = createMemo(() => ruleSummaries(rules.current(), rules.loaded().regions));
  const changed = createMemo(() => changedGroups(rules.saved(), rules.current()));
  const searchesChanged = createMemo(() => changedSearches(rules.saved(), rules.current()));
  const iconOf = (id: RuleGroupId) => GROUPS.find((g) => g.id === id)!;
  const searches = () => rules.current().searches;
  const places = () => rules.current().places;
  const setPlaces = (update: (p: Places) => Places) => rules.edit((p) => ({ ...p, places: update(p.places) }));
  const optionalSummaries = createMemo(() => summaries().filter((s) => OPTIONAL_GROUPS.includes(s.id)));
  const activeOptional = createMemo(() => optionalSummaries().filter((s) => !s.off));
  const optionalChanged = createMemo(() => OPTIONAL_GROUPS.some((id) => changed().has(id)));
  const problems = () => profileProblems(rules.current());
  const hints: Record<string, string> = { full: "Heltid", part: "Deltid", none: "Not specified" };

  const newSearch = () => {
    const next = addSearch(rules.current(), emptySearch("search", "New search"));
    if (next === rules.current()) return;
    rules.replace(next);
    navigate(searchPath(next.searches.at(-1)!.id));
  };

  const quickAdd = () => {
    const raw = quickTerm().trim();
    if (!raw) return;
    const base = emptySearch(raw, raw.slice(0, MAX_SEARCH_NAME));
    const next = addSearch(rules.current(), { ...base, title: { require: [raw.toLocaleLowerCase("sv-SE")], exclude: [] } });
    if (next === rules.current()) {
      say(`At most ${MAX_SEARCHES} searches.`, { error: true });
      return;
    }
    rules.replace(next);
    setQuickTerm("");
    say(`Added “${next.searches.at(-1)!.name}” search.`);
  };

  const quickSave = async () => {
    if (problems().length > 0 || saving()) return;
    setSaving(true);
    try {
      const days = previewDays();
      const answer = await api<{ version: number; bringIn?: BringInAnswer }>("/api/pipeline/profile", {
        profile: rules.current(),
        baseVersion: rules.version(),
        bringInDays: days,
      });
      draftSaved();
      reloadForms();
      const b = answer.bringIn;
      say(
        b && b.added + b.changed > 0
          ? `Saved filters (v${answer.version}). Bringing in ads from the last ${days} days.`
          : `Saved filters (v${answer.version}).`,
      );
      navigate(to("/review"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) say(error.message, { error: true });
      else failed(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Filters"
        lead="Just pick where, hours, and what kind of job. Everything else is optional and tucked away below."
        actions={
          <>
            <a class="button small quiet" href={to("/filters/preview")}>
              <Icon name="eye" size={16} />
              Preview
            </a>
            <a class="button small quiet" href={helpHref("filters")}>
              <Icon name="help" size={16} />
              How filters work
            </a>
          </>
        }
      />
      <Banners show={["rules"]} />
      <p class="muted small">{versionLine(rules)}</p>

      <div class="stack filter-essentials">
        <Section>
          <div class="section-head-row">
            <h2>
              Places
              <Show when={changed().has("places")}>
                {" "}
                <span class="badge accent">Changed</span>
              </Show>
            </h2>
            <span class="muted small">{placesText(places(), rules.loaded().regions, 4)}</span>
          </div>
          <SelectedChips places={places()} regions={rules.loaded().regions} onChange={setPlaces} />
          <details class="disclosure inline-disclosure" open={rules.version() === 0}>
            <summary>
              <span class="disclosure-title">{places().allSweden ? "All of Sweden — click to narrow down" : "Add or change places"}</span>
              <Icon name="chevronDown" size={18} class="disclosure-chevron" />
            </summary>
            <div class="disclosure-body">
              <PlacePicker places={places()} regions={rules.loaded().regions} onChange={setPlaces} bare />
            </div>
          </details>
        </Section>

        <Section>
          <div class="section-head-row">
            <h2>
              Working hours
              <Show when={changed().has("hours")}>
                {" "}
                <span class="badge accent">Changed</span>
              </Show>
            </h2>
          </div>
          <div class="option-grid compact-grid" role="group" aria-label="Working hours">
            <For each={WORKTIMES}>
              {(w) => (
                <label class="option-card compact">
                  <input
                    type="checkbox"
                    checked={rules.current().worktime.includes(w.id)}
                    onChange={() => rules.edit((p) => ({ ...p, worktime: toggleWorktime(p.worktime, w.id) }))}
                  />
                  <span>
                    <strong>{w.label}</strong>
                    <span class="muted small block">{hints[w.id]}</span>
                  </span>
                </label>
              )}
            </For>
          </div>
        </Section>

        <Section>
          <div class="section-head-row" id="searches">
            <h2>What kind of job</h2>
            <span class="muted small">{searches().length === 0 ? "Any job in your places & hours" : `${searches().length} active`}</span>
          </div>
          <p class="muted small">
            {searches().length === 0
              ? "Optional: leave empty to see all jobs in your places and hours, pick a template, or type a job title below."
              : "An ad is kept if it fits any one of these searches."}
            <Show when={searchesChanged().removed > 0}>
              {" "}
              {searchesChanged().removed === 1 ? "1 saved search removed." : `${searchesChanged().removed} saved searches removed.`}
            </Show>
          </p>
          <Show when={searches().length > 0}>
            <ul class="rule-list" aria-label="Searches">
              <For each={searches()}>
                {(s) => (
                  <li>
                    <a class="rule-row" href={searchPath(s.id)}>
                      <span class="rule-icon">
                        <Icon name="search" />
                      </span>
                      <span class="rule-text">
                        <span class="rule-label">
                          {s.name || "Unnamed search"}
                          <Show when={searchesChanged().changed.has(s.id)}>
                            <span class="badge accent">{rules.saved().searches.some((x) => x.id === s.id) ? "Changed" : "New"}</span>
                          </Show>
                        </span>
                        <span class="rule-summary">{searchSummary(s)}</span>
                      </span>
                      <Icon name="chevronRight" class="rule-chevron" />
                    </a>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <div class="field inline quick-search-add">
            <input
              type="text"
              placeholder="Quick add a job title, e.g. Python, Lager, Kundtjänst"
              aria-label="Quick add a job search"
              maxlength={MAX_SEARCH_NAME}
              value={quickTerm()}
              onInput={(e) => setQuickTerm(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  quickAdd();
                }
              }}
            />
            <button type="button" class="button" disabled={quickTerm().trim() === "" || searches().length >= MAX_SEARCHES} onClick={quickAdd}>
              <Icon name="plus" size={16} />
              Add
            </button>
          </div>
          <div class="actions">
            <a class="button" href={to("/filters/templates")}>
              <Icon name="briefcase" size={16} />
              Pick from templates
            </a>
            <button type="button" class="button quiet" disabled={searches().length >= MAX_SEARCHES} onClick={newSearch}>
              <Icon name="plus" size={16} />
              New empty search
            </button>
          </div>
          <Show when={searches().length >= MAX_SEARCHES}>
            <p class="field-hint">At most {MAX_SEARCHES} searches.</p>
          </Show>
        </Section>

        <Problems />

        <Show when={rules.version() === 0 && !rules.dirty()}>
          <div class="actions">
            <button type="button" class="button primary" disabled={problems().length > 0 || saving()} onClick={quickSave}>
              <Icon name="check" size={16} />
              {saving() ? "Saving…" : "Save and show ads"}
            </button>
          </div>
        </Show>

        <details class="disclosure panel-disclosure" open={optionalChanged()}>
          <summary>
            <span class="disclosure-title">
              Optional &amp; advanced rules
              <Show when={optionalChanged()}>
                {" "}
                <span class="badge accent">Changed</span>
              </Show>
            </span>
            <span class="muted small">
              {activeOptional().length === 0
                ? "All off (employment, employers, requirements, reposts)"
                : `${activeOptional().length} active · employment, employers, requirements, reposts`}
            </span>
            <Icon name="chevronDown" size={18} class="disclosure-chevron" />
          </summary>
          <div class="disclosure-body stack">
            <ul class="rule-list" aria-label="Shared rules">
              <For each={optionalSummaries()}>
                {(s) => (
                  <li>
                    <a class="rule-row" href={iconOf(s.id).path}>
                      <span class="rule-icon">
                        <Icon name={iconOf(s.id).icon} />
                      </span>
                      <span class="rule-text">
                        <span class="rule-label">
                          {s.label}
                          <Show when={changed().has(s.id)}>
                            <span class="badge accent">Changed</span>
                          </Show>
                        </span>
                        <span class={s.off ? "rule-summary off" : "rule-summary"}>{s.summary}</span>
                      </span>
                      <Icon name="chevronRight" class="rule-chevron" />
                    </a>
                  </li>
                )}
              </For>
            </ul>
            <div class="actions">
              <a class="button small quiet" href={to("/filters/rerun")}>
                <Icon name="refresh" size={16} />
                Re-run on earlier ads
              </a>
              <a class="button small quiet" href={to("/filters/file")}>
                <Icon name="download" size={16} />
                Import or export
              </a>
            </div>
          </div>
        </details>
      </div>
    </>
  );
}

function Problems() {
  const rules = useRules();
  const problems = () => profileProblems(rules.current());
  return (
    <Show when={problems().length > 0}>
      <Callout tone="warn" title="Fix before saving">
        <ul class="plain-list">
          <For each={problems()}>{(p) => <li>{p}</li>}</For>
        </ul>
      </Callout>
    </Show>
  );
}

/** The frame of one shared rule group's page: a way back, the title, and the next group. */
function GroupPage(props: { id: RuleGroupId; title: string; lead: string; children: JSX.Element }) {
  const rules = useRules();
  const index = () => GROUPS.findIndex((g) => g.id === props.id);
  const next = () => GROUPS[index() + 1];
  const nextLabel = () => {
    const n = next();
    return n ? ruleSummaries(rules.current(), rules.loaded().regions).find((s) => s.id === n.id)?.label : undefined;
  };
  return (
    <>
      <PageHeader title={props.title} lead={props.lead} back={{ href: to("/filters"), label: "Filters" }} />
      <p class="eyebrow">Shared rule: applies to every search</p>
      <div class="stack">{props.children}</div>
      <Problems />
      <nav class="group-nav" aria-label="Rule groups">
        <a class="button quiet" href={to("/filters")}>
          <Icon name="arrowLeft" size={16} />
          All filters
        </a>
        <Show when={next()}>
          {(n) => (
            <a class="button quiet" href={n().path}>
              {nextLabel()}
              <Icon name="chevronRight" size={16} />
            </a>
          )}
        </Show>
      </nav>
    </>
  );
}

// ---- Places ----------------------------------------------------------------------------------------------------

export function PlacesPage() {
  const rules = useRules();
  const places = () => rules.current().places;
  const set = (update: (places: Places) => Places) => rules.edit((p) => ({ ...p, places: update(p.places) }));
  return (
    <GroupPage id="places" title="Places" lead="Ads in the places you choose; several places mean any of them. A whole län also takes ads that only name the län, for example Göteborg, Mölndal and all of Hallands län.">
      <Section class="places-summary">
        <p class="eyebrow">Chosen</p>
        <p class="summary-text">{placesText(places(), rules.loaded().regions, 12)}</p>
        <SelectedChips places={places()} regions={rules.loaded().regions} onChange={set} />
      </Section>
      <PlacePicker places={places()} regions={rules.loaded().regions} onChange={set} />
    </GroupPage>
  );
}

function SelectedChips(props: { places: Places; regions: PlaceRegion[]; onChange: (update: (p: Places) => Places) => void }) {
  const chips = createMemo(() => {
    const regionLabels = new Map(props.regions.map((r) => [r.id, r.label]));
    const municipalityLabels = new Map(props.regions.flatMap((r) => r.municipalities.map((m) => [m.id, m.label] as const)));
    return [
      ...props.places.regions.map((id) => ({ id, label: `All of ${regionLabels.get(id) ?? id}`, region: true })),
      ...props.places.municipalities.map((id) => ({ id, label: municipalityLabels.get(id) ?? id, region: false })),
    ];
  });
  return (
    <Show when={!props.places.allSweden && chips().length > 0}>
      <ul class="chips" aria-label="Chosen places">
        <For each={chips()}>
          {(c) => (
            <li>
              <button
                type="button"
                class="chip removable"
                aria-label={`Remove ${c.label}`}
                onClick={() => {
                  const region = props.regions.find((r) => r.id === c.id);
                  props.onChange((p) => (c.region && region ? setRegion(p, region, false) : setMunicipality(p, c.id, false)));
                }}
              >
                {c.label}
                <Icon name="close" size={14} />
              </button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

function PlacePicker(props: { places: Places; regions: PlaceRegion[]; onChange: (update: (places: Places) => Places) => void; bare?: boolean }) {
  const [search, setSearch] = createSignal("");
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const needle = () => search().trim().toLocaleLowerCase("sv-SE");
  const visible = createMemo(() => {
    const n = needle();
    return props.regions
      .map((r) => {
        const regionMatch = n === "" || r.label.toLocaleLowerCase("sv-SE").includes(n);
        const municipalities = regionMatch ? r.municipalities : r.municipalities.filter((m) => m.label.toLocaleLowerCase("sv-SE").includes(n));
        return { region: r, municipalities, show: regionMatch || municipalities.length > 0, expand: n !== "" && !regionMatch };
      })
      .filter((v) => v.show);
  });
  const toggle = (id: string, on: boolean) =>
    setOpen((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const body = () => (
    <>
      <label class="switch-row">
        <input type="checkbox" class="switch" checked={props.places.allSweden} onChange={(e) => {
            const on = e.currentTarget.checked;
            props.onChange((p) => setAllSweden(p, on));
          }} />
        <span>
          <strong>All of Sweden</strong>
          <span class="muted small block">Every place, and ads without one. Turn off to choose.</span>
        </span>
      </label>
      <div class="search-field">
        <Icon name="search" size={18} />
        <input type="search" placeholder="Find a län or municipality" aria-label="Find a place" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
      </div>
      <Show when={visible().length > 0} fallback={<p class="muted">No län or municipality matches “{search()}”.</p>}>
        <ul class="place-tree" aria-label="Län">
          <For each={visible()}>
            {(v) => {
              const region = v.region;
              const whole = () => props.places.regions.includes(region.id);
              const picked = () => region.municipalities.filter((m) => props.places.municipalities.includes(m.id)).length;
              const covered = () => props.places.allSweden || whole();
              const expanded = () => v.expand || open().has(region.id);
              return (
                <li class="place-region" data-selected={whole() || picked() > 0 ? "" : undefined}>
                  <Collapsible open={expanded()} onOpenChange={(o) => toggle(region.id, o)}>
                    <div class="place-row">
                      <label class="check">
                        <input
                          type="checkbox"
                          checked={covered()}
                          disabled={props.places.allSweden}
                          prop:indeterminate={!covered() && picked() > 0}
                          onChange={(e) => {
                            const on = e.currentTarget.checked;
                            props.onChange((p) => setRegion(p, region, on));
                          }}
                        />
                        <span>{region.label}</span>
                      </label>
                      <span class="place-count muted small">
                        {covered() ? "all" : picked() > 0 ? `${picked()} of ${region.municipalities.length}` : `${region.municipalities.length}`}
                      </span>
                      <CollapsibleTrigger class="icon-button small expand" aria-label={`Municipalities in ${region.label}`}>
                        <Icon name="chevronDown" size={18} />
                      </CollapsibleTrigger>
                    </div>
                    <CollapsiblePanel class="place-panel">
                      <ul class="municipalities">
                        <For each={v.municipalities}>
                          {(m) => (
                            <li>
                              <label class="check">
                                <input
                                  type="checkbox"
                                  checked={covered() || props.places.municipalities.includes(m.id)}
                                  disabled={covered()}
                                  onChange={(e) => {
                                    const on = e.currentTarget.checked;
                                    props.onChange((p) => setMunicipality(p, m.id, on));
                                  }}
                                />
                                <span>{m.label}</span>
                              </label>
                            </li>
                          )}
                        </For>
                      </ul>
                    </CollapsiblePanel>
                  </Collapsible>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </>
  );

  return (
    <Show when={props.bare} fallback={<Section>{body()}</Section>}>
      <div class="stack">{body()}</div>
    </Show>
  );
}

// ---- Working hours, words, employers, requirements, reposts ------------------------------------------------------

export function HoursPage() {
  const rules = useRules();
  const hints: Record<string, string> = { full: "Heltid", part: "Deltid", none: "Ads that don't say" };
  return (
    <GroupPage id="hours" title="Working hours" lead="Keep ads with these hours. Example: Full time and Not given leaves out part-time jobs but keeps ads that don't say.">
      <div class="option-grid" role="group" aria-label="Working hours">
        <For each={WORKTIMES}>
          {(w) => (
            <label class="option-card">
              <input
                type="checkbox"
                checked={rules.current().worktime.includes(w.id)}
                onChange={() => rules.edit((p) => ({ ...p, worktime: toggleWorktime(p.worktime, w.id) }))}
              />
              <span>
                <strong>{w.label}</strong>
                <span class="muted small block">{hints[w.id]}</span>
              </span>
            </label>
          )}
        </For>
      </div>
    </GroupPage>
  );
}

/** A list of words or names, one per line, written into the draft as it is typed. */
function LinesField(props: { label: string; hint: string; value: readonly string[]; onChange: (list: string[]) => void }) {
  // The text as typed, unless the draft changed some other way (discarded, imported): then the draft's lines.
  const [typed, setText] = createSignal(listToLines(props.value));
  const text = () => (JSON.stringify(linesToList(typed())) === JSON.stringify(props.value) ? typed() : listToLines(props.value));
  const count = () => linesToList(text()).length;
  return (
    <label class="field">
      <span class="field-label">{props.label}</span>
      <span class="field-hint">
        {props.hint} One per line, at most {MAX_LIST_ITEMS} lines of {MAX_KEYWORD} characters.
      </span>
      <textarea
        rows="5"
        spellcheck={false}
        value={text()}
        onInput={(e) => {
          const value = e.currentTarget.value;
          setText(value);
          props.onChange(linesToList(value));
        }}
      />
      <span class="field-hint">{count() === 0 ? "Empty: this rule is off." : count() === 1 ? "1 line" : `${count()} lines`}</span>
    </label>
  );
}

export function EmployersPage() {
  const rules = useRules();
  return (
    <GroupPage id="employers" title="Employers" lead="Leave out ads from these employers. A name matches anywhere in the employer's name: “bemanning” leaves out every employer with that in its name.">
      <Section>
        <LinesField
          label="Employers to leave out"
          hint="Names or organisation numbers."
          value={rules.current().excludeEmployers}
          onChange={(list) => rules.edit((p) => ({ ...p, excludeEmployers: list }))}
        />
      </Section>
    </GroupPage>
  );
}

export function RequirementsPage() {
  const rules = useRules();
  return (
    <GroupPage id="requirements" title="Requirements" lead="Drop ads that say they require something you don't have. An ad that doesn't mention it is kept.">
      <Section>
        <label class="switch-row">
          <input
            type="checkbox"
            class="switch"
            checked={rules.current().dropIfDrivingLicenceRequired}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              rules.edit((p) => ({ ...p, dropIfDrivingLicenceRequired: on }));
            }}
          />
          <span>
            <strong>Drop ads that require a driving licence</strong>
          </span>
        </label>
        <label class="switch-row">
          <input
            type="checkbox"
            class="switch"
            checked={rules.current().dropIfExperienceRequired}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              rules.edit((p) => ({ ...p, dropIfExperienceRequired: on }));
            }}
          />
          <span>
            <strong>Drop ads that require experience</strong>
          </span>
        </label>
      </Section>
    </GroupPage>
  );
}

export function RepostsPage() {
  const rules = useRules();
  return (
    <GroupPage id="reposts" title="Reposts" lead="An employer posting the same title again within the days below is marked as a repost and kept out of To review, so a job posted twice shows up once.">
      <Section>
        <label class="switch-row">
          <input
            type="checkbox"
            class="switch"
            checked={rules.current().repost.enabled}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              rules.edit((p) => ({ ...p, repost: { ...p.repost, enabled: on } }));
            }}
          />
          <span>
            <strong>Mark reposts</strong>
          </span>
        </label>
        <label class="field inline">
          <span class="field-label">Same employer and title within</span>
          <input
            type="number"
            inputmode="numeric"
            min="1"
            max="365"
            disabled={!rules.current().repost.enabled}
            value={rules.current().repost.days}
            onInput={(e) => {
              const days = Number.parseInt(e.currentTarget.value, 10);
              rules.edit((p) => ({ ...p, repost: { ...p.repost, days } }));
            }}
          />
          <span>days</span>
        </label>
      </Section>
    </GroupPage>
  );
}

// ---- Employment (shared) ---------------------------------------------------------------------------------------

/** Concepts seen in ads of the last 30 days, for the pickers. */
function useObserved() {
  return createMemo(async () => api<Partial<Record<ConceptRuleKey, ObservedConcept[]>>>("/api/pipeline/occupations?days=30"));
}

export function EmploymentPage() {
  const rules = useRules();
  const observed = useObserved();
  return (
    <GroupPage
      id="employment"
      title="Employment type and duration"
      lead="Keep only, or drop, ads by kind of employment and how long it lasts, for every search: for example drop Behovsanställning. “Keep only these” also drops ads that don't say. The choices are those seen in the last 30 days."
    >
      <Load rows={3}>
        <For each={SHARED_CONCEPT_KEYS}>
          {(key) => (
            <ConceptRuleEditor
              name={conceptRuleName(key)}
              mode={rules.current()[key].mode}
              chosen={rules.current()[key].concepts}
              observed={observed()[key]}
              onMode={(mode) => rules.edit((p) => ({ ...p, [key]: { ...p[key], mode } }))}
              onToggle={(concept, on) => rules.edit((p) => ({ ...p, [key]: toggleConcept(p[key], concept, on) }))}
            />
          )}
        </For>
      </Load>
    </GroupPage>
  );
}

// ---- Searches ------------------------------------------------------------------------------------------------------

/** The search the address names, or a note that there is none (removed, or a draft discarded). */
function WithSearch(props: { children: (search: () => Search) => JSX.Element }) {
  const rules = useRules();
  const params = useParams();
  const search = () => rules.current().searches.find((s) => s.id === params.id);
  return (
    <Show
      when={search()}
      fallback={
        <>
          <PageHeader title="No such search" back={{ href: to("/filters"), label: "Filters" }} />
          <EmptyState icon="search" title="This search isn't in your filters" action={<a class="button" href={`${to("/filters")}#searches`}>Your searches</a>}>
            It may have been removed, or was part of changes that were discarded.
          </EmptyState>
        </>
      }
    >
      {props.children(() => search()!)}
    </Show>
  );
}

export function SearchPage() {
  return <WithSearch>{(search) => <SearchOverview search={search} />}</WithSearch>;
}

function SearchOverview(props: { search: () => Search }) {
  const rules = useRules();
  const navigate = useNavigate();
  const id = () => props.search().id;
  const edit = (update: (s: Search) => Search) => rules.edit((p) => updateSearch(p, id(), update));
  const saved = () => rules.saved().searches.some((s) => s.id === id());
  const parts = () => {
    const s = props.search();
    const occupations = SEARCH_CONCEPT_KEYS.filter((k) => s[k].mode !== "off").map(
      (k) => `${conceptRuleName(k)}: ${s[k].mode === "keepOnly" ? "keep only" : "drop"} ${s[k].concepts.length}`,
    );
    return {
      occupations: occupations.length === 0 ? "Off" : occupations.join(" · "),
      title: wordRuleText(s.title),
      description: wordRuleText(s.description),
    } as Record<SearchPart, string>;
  };

  const duplicate = () => {
    const next = duplicateSearch(rules.current(), id());
    if (next === rules.current()) {
      say(`At most ${MAX_SEARCHES} searches.`, { error: true });
      return;
    }
    rules.replace(next);
    const copy = next.searches.at(-1)!;
    say(`Added “${copy.name}”.`);
    navigate(searchPath(copy.id));
  };

  const remove = () => {
    const name = props.search().name;
    rules.replace(removeSearch(rules.current(), id()));
    say(`“${name}” removed, as an unsaved change.`);
    navigate(`${to("/filters")}#searches`, { replace: true });
  };

  const hasWords = () =>
    props.search().title.require.length > 0 ||
    props.search().title.exclude.length > 0 ||
    props.search().description.require.length > 0 ||
    props.search().description.exclude.length > 0;

  return (
    <>
      <PageHeader
        title={props.search().name || "Unnamed search"}
        back={{ href: `${to("/filters")}#searches`, label: "Filters" }}
        lead="Pick occupations for this kind of job. Keyword lists are optional."
      />
      <Section>
        <label class="field">
          <span class="field-label">Name</span>
          <span class="field-hint">Shown as a label on the ads this search keeps. At most {MAX_SEARCH_NAME} characters.</span>
          <input
            type="text"
            maxlength={MAX_SEARCH_NAME}
            value={props.search().name}
            onInput={(e) => {
              const name = e.currentTarget.value;
              edit((s) => ({ ...s, name }));
            }}
          />
        </label>
      </Section>
      <ul class="rule-list" aria-label={`Rules of ${props.search().name}`}>
        <li>
          <a class="rule-row" href={searchPath(id(), "occupations")}>
            <span class="rule-icon">
              <Icon name="briefcase" />
            </span>
            <span class="rule-text">
              <span class="rule-label">Occupations</span>
              <span class={parts().occupations === "Off" ? "rule-summary off" : "rule-summary"}>{parts().occupations}</span>
            </span>
            <Icon name="chevronRight" class="rule-chevron" />
          </a>
        </li>
      </ul>
      <details class="disclosure panel-disclosure" open={hasWords()}>
        <summary>
          <span class="disclosure-title">Optional keyword filters</span>
          <span class="muted small">{hasWords() ? `Title: ${parts().title} · Text: ${parts().description}` : "Off (let occupations & rating decide)"}</span>
          <Icon name="chevronDown" size={18} class="disclosure-chevron" />
        </summary>
        <div class="disclosure-body stack">
          <ul class="rule-list" aria-label={`Keyword rules of ${props.search().name}`}>
            <For each={SEARCH_PARTS.filter((p) => p.id !== "occupations")}>
              {(part) => (
                <li>
                  <a class="rule-row" href={searchPath(id(), part.id)}>
                    <span class="rule-icon">
                      <Icon name={part.icon} />
                    </span>
                    <span class="rule-text">
                      <span class="rule-label">{part.label}</span>
                      <span class={parts()[part.id] === "Off" ? "rule-summary off" : "rule-summary"}>{parts()[part.id]}</span>
                    </span>
                    <Icon name="chevronRight" class="rule-chevron" />
                  </a>
                </li>
              )}
            </For>
          </ul>
        </div>
      </details>
      <Problems />
      <div class="actions">
        <button type="button" class="button" disabled={rules.current().searches.length >= MAX_SEARCHES} onClick={duplicate}>
          <Icon name="plus" size={16} />
          Duplicate
        </button>
        <AlertDialog>
          <AlertDialogTrigger class="button quiet danger">
            <Icon name="close" size={16} />
            Remove…
          </AlertDialogTrigger>
          <AlertDialogBackdrop class="dialog-backdrop" />
          <AlertDialogContent class="dialog">
            <AlertDialogTitle class="dialog-title">Remove “{props.search().name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {saved()
                ? "Ads it keeps stop coming in once you preview and save; ads already kept stay where they are. You can discard the change until you save."
                : "It hasn't been saved yet, so nothing else changes."}
            </AlertDialogDescription>
            <div class="dialog-actions">
              <AlertDialogClose class="button">Cancel</AlertDialogClose>
              <AlertDialogClose class="button primary" action={remove}>
                Remove
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </>
  );
}

/** The frame of one part of a search: back to the search, the title, and the next part. */
function SearchPartPage(props: { search: () => Search; part: SearchPart; lead: string; children: JSX.Element }) {
  const index = () => SEARCH_PARTS.findIndex((p) => p.id === props.part);
  const next = () => SEARCH_PARTS[index() + 1];
  const name = () => props.search().name || "Unnamed search";
  return (
    <>
      <PageHeader title={SEARCH_PARTS[index()]!.label} lead={props.lead} back={{ href: searchPath(props.search().id), label: name() }} />
      <p class="eyebrow">Search: {name()}</p>
      <div class="stack">{props.children}</div>
      <Problems />
      <nav class="group-nav" aria-label="Parts of this search">
        <a class="button quiet" href={searchPath(props.search().id)}>
          <Icon name="arrowLeft" size={16} />
          {name()}
        </a>
        <Show when={next()}>
          {(n) => (
            <a class="button quiet" href={searchPath(props.search().id, n().id)}>
              {n().label}
              <Icon name="chevronRight" size={16} />
            </a>
          )}
        </Show>
      </nav>
    </>
  );
}

export function SearchWordsPage(props: { field: "title" | "description" }) {
  return (
    <WithSearch>
      {(search) => {
        const rules = useRules();
        const rule = () => search()[props.field];
        const set = (key: "require" | "exclude", list: string[]) =>
          rules.edit((p) => updateSearch(p, search().id, (s) => ({ ...s, [props.field]: { ...s[props.field], [key]: list } })));
        return (
          <SearchPartPage
            search={search}
            part={props.field}
            lead={
              props.field === "title"
                ? "An ad fits this search only if its title has one of the first list and none of the second. Words match inside longer words and ignore capitals: “lärare” also matches Förskollärare. A word on both lists drops the ad."
                : "The same, for the ad's full text, checked once its details arrive. Example: must contain “python” keeps only ads that mention Python. Other searches don't need the word."
            }
          >
            <Section>
              <LinesField label="Must contain one of" hint="An ad fits only if it has at least one of these." value={rule().require} onChange={(list) => set("require", list)} />
              <LinesField label="Must not contain" hint="An ad with any of these doesn't fit." value={rule().exclude} onChange={(list) => set("exclude", list)} />
            </Section>
          </SearchPartPage>
        );
      }}
    </WithSearch>
  );
}

export function SearchOccupationsPage() {
  return (
    <WithSearch>
      {(search) => {
        const rules = useRules();
        const observed = useObserved();
        const set = (key: (typeof SEARCH_CONCEPT_KEYS)[number], update: (rule: ConceptRule) => ConceptRule) =>
          rules.edit((p) => updateSearch(p, search().id, (s) => ({ ...s, [key]: update(s[key]) })));
        return (
          <SearchPartPage
            search={search}
            part="occupations"
            lead="Keep only, or leave out, ads by occupation field and group, for example keep only Data/IT. “Keep only these” also leaves out ads that don't say. The choices are those seen in the last 30 days."
          >
            <Load rows={3}>
              <For each={SEARCH_CONCEPT_KEYS}>
                {(key) => (
                  <ConceptRuleEditor
                    name={conceptRuleName(key)}
                    mode={search()[key].mode}
                    chosen={search()[key].concepts}
                    observed={observed()[key]}
                    onMode={(mode) => set(key, (r) => ({ ...r, mode }))}
                    onToggle={(concept, on) => set(key, (r) => toggleConcept(r, concept, on))}
                  />
                )}
              </For>
            </Load>
          </SearchPartPage>
        );
      }}
    </WithSearch>
  );
}

/** Addresses from before searches: to the search's page when there is one search, else to the list of searches. */
export function OldSearchPartPage(props: { part: SearchPart }) {
  const rules = useRules();
  const navigate = useNavigate();
  onSettled(() => {
    const searches = rules.current().searches;
    navigate(searches.length === 1 ? searchPath(searches[0]!.id, props.part) : `${to("/filters")}#searches`, { replace: true });
  });
  return <p class="muted">Opening your searches…</p>;
}

const CONCEPT_MODES: { value: ConceptMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "keepOnly", label: "Keep only these" },
  { value: "exclude", label: "Drop these" },
];

function ConceptRuleEditor(props: {
  name: string;
  mode: ConceptMode;
  chosen: { id: string; label: string }[];
  observed: ObservedConcept[] | undefined;
  onMode: (mode: ConceptMode) => void;
  onToggle: (concept: { id: string; label: string }, on: boolean) => void;
}) {
  const [id, setId] = createSignal("");
  const [showAll, setShowAll] = createSignal(false);
  const choices = () => conceptChoices(props.observed, props.chosen);
  const shown = () => (showAll() ? choices() : choices().slice(0, 12));

  return (
    <Section title={props.name}>
      <div class="segmented" role="radiogroup" aria-label={`${props.name}: rule`}>
        <For each={CONCEPT_MODES}>
          {(m) => (
            <label class="segment">
              <input type="radio" name={`mode-${props.name}`} value={m.value} checked={props.mode === m.value} onChange={() => props.onMode(m.value)} />
              <span>{m.label}</span>
            </label>
          )}
        </For>
      </div>
      <Show when={props.mode !== "off"}>
        <Show when={choices().length > 0} fallback={<p class="muted small">None seen in the last 30 days yet.</p>}>
          <ul class="concepts">
            <For each={shown()}>
              {(c) => (
                <li>
                  <label class="check">
                    <input type="checkbox" checked={props.chosen.some((x) => x.id === c.id)} onChange={(e) => props.onToggle(c, e.currentTarget.checked)} />
                    <span>
                      {c.label} <span class="muted small">{c.count > 0 ? `${c.count}` : "not seen lately"}</span>
                    </span>
                  </label>
                </li>
              )}
            </For>
          </ul>
          <Show when={choices().length > 12}>
            <button type="button" class="link-button" onClick={() => setShowAll((v) => !v)}>
              {showAll() ? "Show fewer" : `Show all ${choices().length}`}
            </button>
          </Show>
        </Show>
        <div class="field inline">
          <input
            type="text"
            spellcheck={false}
            placeholder="Concept ID, e.g. apaJ_2ja_LuF"
            aria-label={`${props.name}: add by concept ID`}
            value={id()}
            onInput={(e) => setId(e.currentTarget.value)}
          />
          <button
            type="button"
            class="button small"
            onClick={() => {
              const value = id().trim();
              if (!isConceptId(value)) {
                say("A concept ID is letters, digits, “_” and “-”, as Platsbanken writes them.", { error: true });
                return;
              }
              props.onToggle({ id: value, label: value }, true);
              setId("");
            }}
          >
            <Icon name="plus" size={16} />
            Add
          </button>
        </div>
      </Show>
    </Section>
  );
}

// ---- Preview and save ------------------------------------------------------------------------------------------

export function PreviewPage() {
  const rules = useRules();
  const navigate = useNavigate();
  const [note, setNote] = createSignal("");
  const [running, setRunning] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  // Saving brings in the ads of the period just previewed, unless switched off or given another number of days.
  const [bringIn, setBringIn] = createSignal(true);
  const [bringDaysOwn, setBringDaysOwn] = createSignal<number | undefined>();
  const bringDays = () => bringDaysOwn() ?? preview()?.result.days ?? previewDays();
  const bringValid = () => !bringIn() || (Number.isInteger(bringDays()) && bringDays() >= 1 && bringDays() <= MAX_DAYS);
  const key = () => profileKey(rules.current());
  const problems = () => profileProblems(rules.current());
  const fresh = () => preview()?.key === key();
  const canSave = () => problems().length === 0 && (rules.dirty() || rules.version() === 0) && bringValid() && !saving();
  const changed = () => changedGroups(rules.saved(), rules.current());
  const searchChanges = () => changedSearches(rules.saved(), rules.current());

  const run = async () => {
    const snapshot = rules.current();
    const k = profileKey(snapshot);
    setRunning(true);
    try {
      setPreview({ key: k, result: await api<Preview>("/api/pipeline/profile/preview", { profile: snapshot, days: previewDays() }) });
    } catch (error) {
      failed(error);
    } finally {
      setRunning(false);
    }
  };

  const save = async () => {
    if (!canSave()) return;
    setSaving(true);
    try {
      const days = bringIn() ? bringDays() : undefined;
      const answer = await api<{ version: number; bringIn?: BringInAnswer }>("/api/pipeline/profile", {
        profile: rules.current(),
        baseVersion: rules.version(),
        note: note().trim() === "" ? undefined : note().trim(),
        bringInDays: days,
      });
      setNote("");
      draftSaved();
      reloadForms();
      if (answer.bringIn) {
        const b = answer.bringIn;
        say(
          b.added + b.changed > 0
            ? `Saved as filters version ${answer.version}. Bringing in the ads of the last ${days} days: they appear here as their texts are read.`
            : `Saved as filters version ${answer.version}. No ads from the last ${days} days were left to bring in.`,
        );
        navigate(to("/review"));
      } else {
        say(`Saved as filters version ${answer.version}. They decide new ads from now on; bring in earlier ones from Filters → Re-run.`);
        navigate(to("/filters"));
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) say(error.message, { error: true });
      else failed(error);
    } finally {
      setSaving(false);
    }
  };

  // Arriving with changes that haven't been tried yet: try them.
  onSettled(() => {
    if (!fresh() && problems().length === 0 && (rules.dirty() || rules.version() === 0)) void run();
  });

  return (
    <>
      <PageHeader
        title="Preview and save"
        back={{ href: to("/filters"), label: "Filters" }}
        lead="A preview only counts: it shows what the rules would do to recent ads, changes nothing and puts no ads in To review. Save to use the rules; only a previewed version can be saved."
      />
      <Show
        when={rules.dirty() || rules.version() === 0}
        fallback={
          <EmptyState icon="check" title="No unsaved changes" action={<a class="button" href={to("/filters")}>Back to the filters</a>}>
            The filters in use are version {rules.version()}. Change a rule group and come back here to save it.
          </EmptyState>
        }
      >
        <Show when={changed().size > 0 || searchChanges().changed.size > 0 || searchChanges().removed > 0}>
          <Section title="What you changed">
            <ul class="rule-list compact">
              <For each={ruleSummaries(rules.current(), rules.loaded().regions).filter((s) => changed().has(s.id))}>
                {(s) => (
                  <li>
                    <a class="rule-row" href={GROUPS.find((g) => g.id === s.id)!.path}>
                      <span class="rule-text">
                        <span class="rule-label">{s.label}</span>
                        <span class="rule-summary">{s.summary}</span>
                      </span>
                      <Icon name="chevronRight" class="rule-chevron" />
                    </a>
                  </li>
                )}
              </For>
              <For each={rules.current().searches.filter((s) => searchChanges().changed.has(s.id))}>
                {(s) => (
                  <li>
                    <a class="rule-row" href={searchPath(s.id)}>
                      <span class="rule-text">
                        <span class="rule-label">
                          Search: {s.name || "Unnamed search"}
                          <span class="badge accent">{rules.saved().searches.some((x) => x.id === s.id) ? "Changed" : "New"}</span>
                        </span>
                        <span class="rule-summary">{searchSummary(s)}</span>
                      </span>
                      <Icon name="chevronRight" class="rule-chevron" />
                    </a>
                  </li>
                )}
              </For>
              <For each={rules.saved().searches.filter((s) => !rules.current().searches.some((x) => x.id === s.id))}>
                {(s) => (
                  <li class="rule-row">
                    <span class="rule-text">
                      <span class="rule-label">
                        Search: {s.name}
                        <span class="badge">Removed</span>
                      </span>
                      <span class="rule-summary">{searchSummary(s)}</span>
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Section>
        </Show>
        <Show when={problems().length > 0}>
          <Callout tone="warn" title="Fix these first">
            <ul class="plain-list">
              <For each={problems()}>{(p) => <li>{p}</li>}</For>
            </ul>
          </Callout>
        </Show>
        <Section title="1. Preview">
          <div class="field inline">
            <label class="field-label" for="preview-days">
              Test on the ads of the last
            </label>
            <input
              id="preview-days"
              type="number"
              inputmode="numeric"
              min="1"
              max={MAX_DAYS}
              value={previewDays()}
              onInput={(e) => setPreviewDays(Number.parseInt(e.currentTarget.value, 10))}
            />
            <span>days</span>
          </div>
          <div class="actions">
            <button type="button" class="button" disabled={problems().length > 0 || running()} onClick={run}>
              <Icon name="eye" size={16} />
              {running() ? "Previewing…" : preview() ? "Preview again" : "Preview"}
            </button>
          </div>
          <Show when={preview()}>{(p) => <PreviewView p={p().result} stale={!fresh()} />}</Show>
        </Section>
        <Section title="2. Save">
          <label class="field">
            <span class="field-label">What changed (optional)</span>
            <input type="text" maxlength="200" value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
          </label>
          <div class="bring-in-choice">
            <label class="check-row">
              <input type="checkbox" checked={bringIn()} onChange={(e) => setBringIn(e.currentTarget.checked)} />
              <span>Also bring in ads from the last</span>
            </label>
            <input
              class="days-input"
              type="number"
              inputmode="numeric"
              min="1"
              max={MAX_DAYS}
              aria-label="Days to bring in"
              disabled={!bringIn()}
              value={bringDays()}
              onInput={(e) => setBringDaysOwn(Number.parseInt(e.currentTarget.value, 10))}
            />
            <span>days</span>
          </div>
          <p class="field-hint">
            <BringInHint on={bringIn()} days={bringDays()} valid={bringValid()} preview={fresh() ? preview()?.result : undefined} />
          </p>
          <div class="actions">
            <button type="button" class="button primary" disabled={!canSave()} onClick={save}>
              <Icon name="check" size={16} />
              {saving() ? "Saving…" : bringIn() ? "Save and bring in ads" : "Save these filters"}
            </button>
            <button type="button" class="button quiet" onClick={() => rules.discard()}>
              Discard changes
            </button>
          </div>
          <p class="field-hint">{fresh() ? "Previewed: ready to save." : "You can save right away, or wait for the preview count above."}</p>
        </Section>
      </Show>
    </>
  );
}

function n(value: number): string {
  return value.toLocaleString("sv-SE");
}

/**
 * What saving will do about earlier ads. With a bring-in over the period just previewed, the preview's total says about
 * how many end up in To review, and how long reading their texts takes.
 */
function BringInHint(props: { on: boolean; days: number; valid: boolean; preview: Preview | undefined }) {
  const t = () => props.preview?.total;
  const sameDays = () => props.preview !== undefined && props.preview.days === props.days;
  const kept = () => {
    const total = t();
    if (!total) return "";
    return total.unsure > 0 ? `${n(total.kept - total.unsure)}–${n(total.kept)}` : n(total.kept);
  };
  return (
    <Show
      when={props.on}
      fallback={<>Saved filters decide only ads published from now on. To review stays as it is until new ads arrive, or until you bring in earlier ones.</>}
    >
      <Show when={props.valid} fallback={<>Bring in 1 to {MAX_DAYS} days.</>}>
        <Show
          when={sameDays() && t()}
          fallback={<>Ads of the last {props.days} days that pass are taken into To review. Preview {props.days} days to see about how many.</>}
        >
          {(total) => (
            <>
              This brings about {kept()} {total().kept === 1 ? "ad" : "ads"} into To review, as the preview counted. You land there and they appear as their texts are
              read ({readingTime(total().kept) || "at once"}). Ads you already acted on stay where they are.
            </>
          )}
        </Show>
      </Show>
    </Show>
  );
}

/**
 * The preview. The total is every ad of the period, each once, decided by the same rules a save and re-run use; ads
 * kept only because a rule couldn't be checked yet (no details known) make it a range. Below it, what happens to the
 * ads already in the pipeline.
 */
function PreviewView(props: { p: Preview; stale: boolean }) {
  const t = () => props.p.total;
  const sure = () => t().kept - t().unsure;
  const keptText = () => (t().unsure > 0 ? `${n(sure())}–${n(t().kept)}` : n(t().kept));
  const pipeline = () =>
    [
      ["Ads in the pipeline then", props.p.evaluated],
      ["Would be kept", props.p.kept],
      ["Would be dropped", props.p.dropped],
      ["Would change if re-run", props.p.wouldChange],
      ["Already rated or acted on (not changed)", props.p.alreadyHandled],
      ["Still fetching details", props.p.awaitingDetails],
    ] as const;
  const droppedSamples = () => {
    const seen = new Set<string>();
    return [...props.p.droppedSamples, ...props.p.earlier.droppedSamples].filter((x) => !seen.has(x.id) && seen.add(x.id)).slice(0, 10);
  };
  const notes = () => {
    const lines: string[] = [];
    if (t().factsUnknown > 0)
      lines.push(
        `Occupation and employment are not known yet for ${n(t().factsUnknown)} ${t().factsUnknown === 1 ? "ad" : "ads"}: rules on them are skipped there, and the server learns them at its next full read of Platsbanken.`,
      );
    if (t().textUnknown > 0)
      lines.push(
        `The full text of ${n(t().textUnknown)} ${t().textUnknown === 1 ? "ad" : "ads"} isn't fetched yet: description words are checked once a re-run fetches it.`,
      );
    if (t().unsure > 0) lines.push(`So ${n(t().unsure)} of the kept ${t().unsure === 1 ? "ad passes" : "ads pass"} only for now, and could still be dropped.`);
    return lines;
  };

  return (
    <div class={props.stale ? "preview stale" : "preview"}>
      <Show when={props.stale}>
        <Callout tone="warn">The rules changed after this preview: preview again before saving.</Callout>
      </Show>
      <div class="stat-row">
        <div class="stat">
          <span class={t().unsure > 0 ? "stat-value range" : "stat-value"}>{keptText()}</span>
          <span class="stat-label">would be kept</span>
        </div>
        <div class="stat">
          <span class="stat-value">{n(t().dropped)}</span>
          <span class="stat-label">dropped</span>
        </div>
        <div class="stat">
          <span class="stat-value">{n(t().ads)}</span>
          <span class="stat-label">ads in the last {props.p.days} days</span>
        </div>
      </div>
      <p class="muted small">
        Counted only: none of these ads is in To review until you save and bring them in. Every ad of the period is counted once, with every rule, as
        saving would decide it.
        <Show when={t().duplicates > 0}> {n(t().duplicates)} more would be marked as reposts.</Show>
      </p>
      <Show when={notes().length > 0}>
        <Callout tone="info" title="Not everything is known yet">
          <ul class="plain-list">
            <For each={notes()}>{(line) => <li>{line}</li>}</For>
          </ul>
        </Callout>
      </Show>
      <Show when={t().perSearch.length > 0}>
        <h3>Kept by each search</h3>
        <p class="muted small">An ad that fits several searches counts under each, so these can add up to more than the total.</p>
        <Facts rows={t().perSearch.map((s) => [s.name, n(s.kept)] as const)} />
      </Show>
      <Counts title="Dropped by rule" counts={t().perRule} />
      <Samples title="Examples kept" samples={t().keptSamples} />
      <Samples title="Examples dropped" samples={droppedSamples()} />
      <Show when={props.p.evaluated > 0}>
        <h3>Ads already in the pipeline</h3>
        <p class="muted small">What saving and re-running would do to ads already decided. Ads you rated or acted on stay where they are.</p>
        <Facts rows={pipeline().map(([k, v]) => [k, n(v)] as const)} />
      </Show>
    </div>
  );
}

function Counts(props: { title: string; counts: RuleCount[] }) {
  return (
    <Show when={props.counts.length > 0}>
      <h3>{props.title}</h3>
      <Facts rows={props.counts.map((r) => [r.name, String(r.count)] as const)} />
    </Show>
  );
}

function Samples(props: { title: string; samples: PreviewSample[] }) {
  return (
    <Show when={props.samples.length > 0}>
      <h3>{props.title}</h3>
      <ul class="sample-list">
        <For each={props.samples}>
          {(s) => (
            <li>
              <strong>{s.headline}</strong> <span class="muted">{[s.employer, s.place].filter(Boolean).join(" · ")}</span>
              <span class="block small">{s.reason}</span>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

// ---- Re-run, import and export -------------------------------------------------------------------------------------

export function RerunPage() {
  const rules = useRules();
  const navigate = useNavigate();
  const [days, setDays] = createSignal(30);
  const valid = () => Number.isInteger(days()) && days() >= 1 && days() <= MAX_DAYS;

  const rerun = async () => {
    try {
      const answer = await api<BringInAnswer>("/api/pipeline/profile/rerun", { days: days() });
      say(`${answer.changed} ads moved, ${answer.added} earlier ads taken in: those that pass appear in To review as their texts are read.`);
      reloadForms();
      navigate(to("/review"));
    } catch (error) {
      failed(error);
    }
  };

  return (
    <>
      <PageHeader
        title="Re-run on earlier ads"
        back={{ href: to("/filters"), label: "Filters" }}
        lead="Saved filters decide new ads. A re-run decides recent ads again with them: ads you haven't acted on move between To review and Filtered out, and earlier ads that now pass are taken in."
      />
      <Show when={rules.dirty()}>
        <Callout tone="warn" title="You have unsaved changes">
          A re-run uses the saved filters (version {rules.version()}), not your changes. Save them first to re-run with them.
        </Callout>
      </Show>
      <Section>
        <p class="muted small">{versionLine(rules)}</p>
        <label class="field inline">
          <span class="field-label">Decide again the untouched ads of the last</span>
          <input type="number" inputmode="numeric" min="1" max={MAX_DAYS} value={days()} onInput={(e) => setDays(Number.parseInt(e.currentTarget.value, 10))} />
          <span>days</span>
        </label>
        <AlertDialog>
          <AlertDialogTrigger class="button primary" disabled={rules.version() === 0 || !valid()}>
            <Icon name="refresh" size={16} />
            Re-run…
          </AlertDialogTrigger>
          <AlertDialogBackdrop class="dialog-backdrop" />
          <AlertDialogContent class="dialog">
            <AlertDialogTitle class="dialog-title">Re-run the filters?</AlertDialogTitle>
            <AlertDialogDescription>
              The untouched ads of the last {days()} days are decided again with filters version {rules.version()}. Ads you rated or acted on stay where they
              are.
            </AlertDialogDescription>
            <div class="dialog-actions">
              <AlertDialogClose class="button">Cancel</AlertDialogClose>
              <AlertDialogClose class="button primary" action={rerun}>
                Re-run
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      </Section>
    </>
  );
}

export function FilePage() {
  const rules = useRules();
  const navigate = useNavigate();

  const exportRules = () => {
    const blob = new Blob([JSON.stringify(rules.current(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = profileFileName(rules.version(), Date.now());
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const importRules = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      say("That file is too big to be a rules file.", { error: true });
      return;
    }
    try {
      rules.replace(normalizeProfile(JSON.parse(await file.text())));
      setPreview(undefined);
      say("Loaded as unsaved changes. Preview, then save to use them.");
      navigate(to("/filters/preview"));
    } catch {
      say("That file is not a rules file.", { error: true });
    }
  };

  return (
    <>
      <PageHeader title="Import or export" back={{ href: to("/filters"), label: "Filters" }} lead="Keep the filters as a file, or load a file you kept." />
      <div class="card-grid two">
        <Section title="Export">
          <p class="muted small">{rules.dirty() ? "Downloads the filters as they are now, with your unsaved changes." : `Downloads filters version ${rules.version()}.`}</p>
          <div class="actions">
            <button type="button" class="button" onClick={exportRules}>
              <Icon name="download" size={16} />
              Export filters
            </button>
          </div>
        </Section>
        <Section title="Import">
          <p class="muted small">Loads a file as unsaved changes; you preview and save it as usual.</p>
          <div class="actions">
            <label class="button">
              <Icon name="upload" size={16} />
              Import a file…
              <input
                type="file"
                accept="application/json,.json"
                class="visually-hidden"
                onChange={(e) => {
                  const input = e.currentTarget;
                  void importRules(input.files?.[0]);
                  input.value = "";
                }}
              />
            </label>
          </div>
        </Section>
      </div>
    </>
  );
}

export { aria };
