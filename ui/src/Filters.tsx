// Filters: the two hard filters from the JobTech API itself — places (län and municipalities) and working hours.
// Both are edited right on /app/filters (and also have /places and /hours routes for bookmarks); saving applies them
// directly without requiring a separate preview step, while Preview remains one click away.
import type { JSX } from "@solidjs/web";
import { useLocation, useNavigate } from "@solidjs/router";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger,
} from "@ui-sdk/solid/alert-dialog";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible";
import { For, Show, createMemo, createSignal, onSettled } from "solid-js";
import { ApiError, api } from "./api";
import { Banners } from "./Banners";
import { helpHref } from "./Help";
import { Icon, type IconName } from "./Icon";
import {
  MAX_DAYS, WORKTIMES, aria, changeCount, changedGroups, normalizeProfile, placesText, profileFileName, profileKey, profileProblems, readingTime,
  ruleSummaries, setAllSweden, setMunicipality, setRegion, toggleWorktime, whenText, type RuleGroupId,
} from "./logic";
import { to } from "./nav";
import { Callout, EmptyState, Facts, Load, PageHeader, Section } from "./Page";
import { RulesContext, draftSaved, preview, previewDays, setPreview, setPreviewDays, useRules, type Rules } from "./rules";
import { failed, formVersion, now, reloadForms, say } from "./state";
import type { BringInAnswer, PlaceRegion, Places, Preview, PreviewSample, ProfileAnswer, RuleCount } from "./types";

const MAX_IMPORT_BYTES = 64 * 1024;

export const GROUPS: readonly { id: RuleGroupId; icon: IconName; path: string }[] = [
  { id: "places", icon: "map", path: to("/filters/places") },
  { id: "hours", icon: "clock", path: to("/filters/hours") },
];

/** Loads the saved filters and the places once for every Filters page, and shows the unsaved-changes bar. */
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
  const hidden = () => path() === to("/filters/preview");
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
            <span class="muted"> · {changed() === 1 ? "1 filter" : `${changed()} filters`} changed.</span>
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
  return answer.version === 0 ? "Not saved yet: pick places and working hours below, then click Save." : `Saved as version ${answer.version}, ${whenText(answer.savedUtc, now())}.`;
}

export function FiltersOverview() {
  const rules = useRules();
  const navigate = useNavigate();
  const [saving, setSaving] = createSignal(false);
  const changed = createMemo(() => changedGroups(rules.saved(), rules.current()));
  const places = () => rules.current().places;
  const setPlaces = (update: (p: Places) => Places) => rules.edit((p) => ({ ...p, places: update(p.places) }));
  const problems = () => profileProblems(rules.current());
  const hints: Record<string, string> = { full: "Heltid", part: "Deltid", none: "Not specified" };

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
        lead="Choose where to look and which working hours to keep."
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

        <Problems />

        <Show when={rules.version() === 0 && !rules.dirty()}>
          <div class="actions">
            <button type="button" class="button primary" disabled={problems().length > 0 || saving()} onClick={quickSave}>
              <Icon name="check" size={16} />
              {saving() ? "Saving…" : "Save and show ads"}
            </button>
          </div>
        </Show>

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

/** Standalone page frame for /filters/places and /filters/hours. */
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
      <div class="stack">{props.children}</div>
      <Problems />
      <nav class="group-nav" aria-label="Filters">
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
        <input
          type="checkbox"
          class="switch"
          checked={props.places.allSweden}
          onChange={(e) => {
            const on = e.currentTarget.checked;
            props.onChange((p) => setAllSweden(p, on));
          }}
        />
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

// ---- Working hours ---------------------------------------------------------------------------------------------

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

// ---- Preview and save ------------------------------------------------------------------------------------------

export function PreviewPage() {
  const rules = useRules();
  const navigate = useNavigate();
  const [note, setNote] = createSignal("");
  const [running, setRunning] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [bringIn, setBringIn] = createSignal(true);
  const [bringDaysOwn, setBringDaysOwn] = createSignal<number | undefined>();
  const bringDays = () => bringDaysOwn() ?? preview()?.result.days ?? previewDays();
  const bringValid = () => !bringIn() || (Number.isInteger(bringDays()) && bringDays() >= 1 && bringDays() <= MAX_DAYS);
  const key = () => profileKey(rules.current());
  const problems = () => profileProblems(rules.current());
  const fresh = () => preview()?.key === key();
  const canSave = () => problems().length === 0 && (rules.dirty() || rules.version() === 0) && bringValid() && !saving();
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

  onSettled(() => {
    if (!fresh() && problems().length === 0 && (rules.dirty() || rules.version() === 0)) void run();
  });

  return (
    <>
      <PageHeader
        title="Preview and save"
        back={{ href: to("/filters"), label: "Filters" }}
        lead="A preview only counts: it shows what your places and working hours would do to recent ads, changes nothing and puts no ads in To review."
      />
      <Show
        when={rules.dirty() || rules.version() === 0}
        fallback={
          <EmptyState icon="check" title="No unsaved changes" action={<a class="button" href={to("/filters")}>Back to the filters</a>}>
            The filters in use are version {rules.version()}. Change places or working hours and come back here to preview or save.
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

  return (
    <div class={props.stale ? "preview stale" : "preview"}>
      <Show when={props.stale}>
        <Callout tone="warn">The filters changed after this preview: preview again to refresh the count.</Callout>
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
        Counted only: none of these ads is in To review until you save and bring them in.
      </p>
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
      say("That file is too big to be a filters file.", { error: true });
      return;
    }
    try {
      rules.replace(normalizeProfile(JSON.parse(await file.text())));
      setPreview(undefined);
      say("Loaded as unsaved changes. Save when ready.");
      navigate(to("/filters"));
    } catch {
      say("That file is not a filters file.", { error: true });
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
          <p class="muted small">Loads a file as unsaved changes; older rules files import their places and working hours.</p>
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
