// Filters: the hard rules that decide which new ads enter the pipeline. An overview lists each rule group with its
// current value; each group has a page of its own. All pages edit one draft (rules.ts): an "unsaved changes" bar leads
// to Preview, which tests the draft on recent ads, and only a previewed draft can be saved.
import type { JSX } from "@solidjs/web";
import { useLocation, useNavigate } from "@solidjs/router";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger,
} from "@ui-sdk/solid/alert-dialog";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible";
import { For, Show, createMemo, createSignal, onSettled } from "solid-js";
import { ApiError, api } from "./api";
import { Banners } from "./Banners";
import { Icon, type IconName } from "./Icon";
import {
  CONCEPT_RULE_KEYS, MAX_KEYWORD, MAX_LIST_ITEMS, WORKTIMES, aria, changedGroups, conceptChoices, conceptRuleName, isConceptId, linesToList, listToLines,
  normalizeProfile, placesText, profileFileName, profileKey, profileProblems, ruleSummaries, setAllSweden, setMunicipality, setRegion, toggleConcept,
  toggleWorktime, whenText, type RuleGroupId,
} from "./logic";
import { to } from "./nav";
import { helpHref } from "./Help";
import { Callout, EmptyState, Facts, Load, PageHeader, Section } from "./Page";
import { RulesContext, draftSaved, preview, previewDays, setPreview, setPreviewDays, useRules, type Rules } from "./rules";
import { failed, formVersion, now, reloadForms, say } from "./state";
import type { ConceptMode, ConceptRuleKey, ObservedConcept, PlaceRegion, Places, Preview, PreviewSample, ProfileAnswer, RuleCount } from "./types";

const MAX_DAYS = 90;
const MAX_IMPORT_BYTES = 64 * 1024;

export const GROUPS: readonly { id: RuleGroupId; icon: IconName; path: string }[] = [
  { id: "places", icon: "map", path: to("/filters/places") },
  { id: "hours", icon: "clock", path: to("/filters/hours") },
  { id: "title", icon: "text", path: to("/filters/title") },
  { id: "description", icon: "papers", path: to("/filters/description") },
  { id: "employers", icon: "building", path: to("/filters/employers") },
  { id: "requirements", icon: "badge", path: to("/filters/requirements") },
  { id: "occupations", icon: "briefcase", path: to("/filters/occupations") },
  { id: "reposts", icon: "repeat", path: to("/filters/reposts") },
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
  const onPreview = () => location.pathname.replace(/\/$/, "") === to("/filters/preview");
  const changed = () => changedGroups(rules.saved(), rules.current()).size;
  return (
    <Show when={rules.dirty() && !onPreview()}>
      <div class="unsaved-bar" role="region" aria-label="Unsaved changes">
        <div class="container unsaved-inner">
          <p>
            <strong>Unsaved changes</strong>
            <span class="muted"> · {changed() === 1 ? "1 rule group" : `${changed()} rule groups`} changed. Nothing is used until you preview and save.</span>
          </p>
          <div class="actions">
            <button type="button" class="button quiet" onClick={() => rules.discard()}>
              Discard
            </button>
            <a class="button primary" href={to("/filters/preview")}>
              Preview and save
              <Icon name="chevronRight" size={16} />
            </a>
          </div>
        </div>
      </div>
    </Show>
  );
}

function versionLine(rules: Rules): string {
  const answer = rules.loaded().answer;
  return answer.version === 0 ? "Not saved yet: no ads come in until filters are saved." : `Saved as version ${answer.version}, ${whenText(answer.savedUtc, now())}.`;
}

export function FiltersOverview() {
  const rules = useRules();
  const summaries = createMemo(() => ruleSummaries(rules.current(), rules.loaded().regions));
  const changed = createMemo(() => changedGroups(rules.saved(), rules.current()));
  const iconOf = (id: RuleGroupId) => GROUPS.find((g) => g.id === id)!;

  return (
    <>
      <PageHeader
        title="Filters"
        lead="These rules decide which new ads reach To review. Open a group to change it; then preview the changes on recent ads and save."
        actions={
          <a class="button small quiet" href={helpHref("filters")}>
            <Icon name="help" size={16} />
            How filters work
          </a>
        }
      />
      <Banners show={["rules"]} />
      <p class="muted small">{versionLine(rules)}</p>
      <ul class="rule-list" aria-label="Rule groups">
        <For each={summaries()}>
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
      <div class="card-grid two">
        <a class="link-card" href={to("/filters/templates")}>
          <Icon name="briefcase" />
          <span>
            <strong>Templates</strong>
            <span class="muted small">Example rules for common jobs, to start from and adapt.</span>
          </span>
        </a>
        <a class="link-card" href={to("/filters/preview")}>
          <Icon name="eye" />
          <span>
            <strong>Preview and save</strong>
            <span class="muted small">Test changes on recent ads before they are used.</span>
          </span>
        </a>
        <a class="link-card" href={to("/filters/rerun")}>
          <Icon name="refresh" />
          <span>
            <strong>Re-run on earlier ads</strong>
            <span class="muted small">Decide recent ads again with the saved rules.</span>
          </span>
        </a>
        <a class="link-card" href={to("/filters/file")}>
          <Icon name="download" />
          <span>
            <strong>Import or export</strong>
            <span class="muted small">Keep the rules as a file, or load one.</span>
          </span>
        </a>
      </div>
    </>
  );
}

/** The frame of one rule group's page: a way back, the title, and the next group. */
function GroupPage(props: { id: RuleGroupId; title: string; lead: string; children: JSX.Element }) {
  const rules = useRules();
  const index = () => GROUPS.findIndex((g) => g.id === props.id);
  const next = () => GROUPS[index() + 1];
  const nextLabel = () => {
    const n = next();
    return n ? ruleSummaries(rules.current(), rules.loaded().regions).find((s) => s.id === n.id)?.label : undefined;
  };
  const problems = () => profileProblems(rules.current());
  return (
    <>
      <PageHeader title={props.title} lead={props.lead} back={{ href: to("/filters"), label: "Filters" }} />
      <div class="stack">{props.children}</div>
      <Show when={problems().length > 0}>
        <Callout tone="warn" title="Fix before saving">
          <ul class="plain-list">
            <For each={problems()}>{(p) => <li>{p}</li>}</For>
          </ul>
        </Callout>
      </Show>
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

function PlacePicker(props: { places: Places; regions: PlaceRegion[]; onChange: (update: (places: Places) => Places) => void }) {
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

  return (
    <Section>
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
    </Section>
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

export function WordsPage(props: { field: "title" | "description" }) {
  const rules = useRules();
  const title = () => props.field === "title";
  return (
    <GroupPage
      id={props.field}
      title={title() ? "Title words" : "Description words"}
      lead={
        title()
          ? "An ad is kept if its title has one of the first list and none of the second. Words match inside longer words and ignore capitals: “lärare” also matches Förskollärare."
          : "The same, for the ad's full text, checked once its details arrive. Example: must contain “python” keeps only ads that mention Python."
      }
    >
      <Section>
        <LinesField
          label="Must contain one of"
          hint="An ad is kept only if it has at least one of these."
          value={rules.current()[props.field].require}
          onChange={(list) => rules.edit((p) => ({ ...p, [props.field]: { ...p[props.field], require: list } }))}
        />
        <LinesField
          label="Must not contain"
          hint="An ad with any of these is dropped."
          value={rules.current()[props.field].exclude}
          onChange={(list) => rules.edit((p) => ({ ...p, [props.field]: { ...p[props.field], exclude: list } }))}
        />
      </Section>
    </GroupPage>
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

// ---- Occupations and employment ----------------------------------------------------------------------------------

export function OccupationsPage() {
  const rules = useRules();
  const observed = createMemo(async () => api<Partial<Record<ConceptRuleKey, ObservedConcept[]>>>("/api/pipeline/occupations?days=30"));
  return (
    <GroupPage
      id="occupations"
      title="Occupations and employment"
      lead="Keep only, or drop, ads by occupation field and group, kind of employment and duration, for example keep only Data/IT. “Keep only these” also drops ads that don't say. The choices are those seen in the last 30 days."
    >
      <Load rows={4}>
        <For each={CONCEPT_RULE_KEYS}>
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
  const key = () => profileKey(rules.current());
  const problems = () => profileProblems(rules.current());
  const fresh = () => preview()?.key === key();
  const canSave = () => problems().length === 0 && fresh() && (rules.dirty() || rules.version() === 0);
  const changed = () => changedGroups(rules.saved(), rules.current());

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
    try {
      const answer = await api<{ version: number }>("/api/pipeline/profile", {
        profile: rules.current(),
        baseVersion: rules.version(),
        note: note().trim() === "" ? undefined : note().trim(),
      });
      say(`Saved as filters version ${answer.version}. New ads are decided with them; re-run to apply them to earlier ones.`);
      setNote("");
      draftSaved();
      reloadForms();
      navigate(to("/filters"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) say(error.message, { error: true });
      else failed(error);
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
        lead="See what the rules would have done to recent ads. Nothing changes until you save, and only a previewed version can be saved."
      />
      <Show
        when={rules.dirty() || rules.version() === 0}
        fallback={
          <EmptyState icon="check" title="No unsaved changes" action={<a class="button" href={to("/filters")}>Back to the filters</a>}>
            The filters in use are version {rules.version()}. Change a rule group and come back here to save it.
          </EmptyState>
        }
      >
        <Show when={changed().size > 0}>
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
          <div class="actions">
            <button type="button" class="button primary" disabled={!canSave()} onClick={save}>
              <Icon name="check" size={16} />
              Save these filters
            </button>
            <button type="button" class="button quiet" onClick={() => rules.discard()}>
              Discard changes
            </button>
          </div>
          <p class="field-hint">{fresh() ? "Previewed: ready to save." : "Save is enabled once these exact rules have been previewed."}</p>
        </Section>
      </Show>
    </>
  );
}

function PreviewView(props: { p: Preview; stale: boolean }) {
  const summary = () =>
    [
      ["Ads in the pipeline then", props.p.evaluated],
      ["Would be kept", props.p.kept],
      ["Would be dropped", props.p.dropped],
      ["Reposts", props.p.duplicates],
      ["Would change if re-run", props.p.wouldChange],
      ["Already rated or acted on (not changed)", props.p.alreadyHandled],
      ["Still fetching details", props.p.awaitingDetails],
      ["Would be added by a re-run", props.p.notYetCandidates],
    ] as const;

  return (
    <div class={props.stale ? "preview stale" : "preview"}>
      <Show when={props.stale}>
        <Callout tone="warn">The rules changed after this preview: preview again before saving.</Callout>
      </Show>
      <div class="stat-row">
        <div class="stat">
          <span class="stat-value">{props.p.kept.toLocaleString("sv-SE")}</span>
          <span class="stat-label">kept</span>
        </div>
        <div class="stat">
          <span class="stat-value">{props.p.dropped.toLocaleString("sv-SE")}</span>
          <span class="stat-label">dropped</span>
        </div>
        <div class="stat">
          <span class="stat-value">{props.p.evaluated.toLocaleString("sv-SE")}</span>
          <span class="stat-label">in the last {props.p.days} days</span>
        </div>
      </div>
      <Facts rows={summary().map(([k, v]) => [k, v.toLocaleString("sv-SE")] as const)} />
      <Counts title="Dropped by rule" counts={props.p.perRule} />
      <Samples title="Examples kept" samples={props.p.keptSamples} />
      <Samples title="Examples dropped" samples={props.p.droppedSamples} />
      <Show when={props.p.earlier.ads > 0}>
        <h3>Earlier ads not in the pipeline: {props.p.earlier.ads}</h3>
        <p class="muted small">
          An estimate on title, place, hours and employer name only: occupation, employment, licence, experience, description and repost rules need details,
          which a re-run fetches.
        </p>
        <Facts rows={[["Would be kept", String(props.p.earlier.kept)]]} />
        <Counts title="Dropped" counts={props.p.earlier.perRule} />
        <Samples title="Examples dropped" samples={props.p.earlier.droppedSamples} />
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
  const [days, setDays] = createSignal(30);
  const valid = () => Number.isInteger(days()) && days() >= 1 && days() <= MAX_DAYS;

  const rerun = async () => {
    try {
      const answer = await api<{ changed: number; added: number }>("/api/pipeline/profile/rerun", { days: days() });
      say(`${answer.changed} ads moved, ${answer.added} earlier ads taken in (their details are being fetched).`);
      reloadForms();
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
