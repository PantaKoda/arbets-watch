import { Errored, For, Loading, Show, createMemo, createSignal } from "solid-js";
import { ApiError, api, describe } from "./api";
import {
  CONCEPT_RULE_KEYS, MAX_KEYWORD, WORKTIMES, conceptChoices, conceptRuleName, isConceptId, linesToList, listToLines, normalizeProfile, placeSummary,
  profileFileName, profileProblems, setAllSweden, setMunicipality, setRegion, toggleConcept, toggleWorktime, whenText,
  aria,
} from "./logic";
import { failed, formVersion, reloadForms, say } from "./state";
import type { ConceptMode, ConceptRuleKey, ObservedConcept, PlaceRegion, Places, Preview, PreviewSample, Profile, ProfileAnswer, RuleCount } from "./types";

const MAX_DAYS = 90;
const MAX_IMPORT_BYTES = 64 * 1024;

interface Loaded {
  answer: ProfileAnswer;
  observed: Partial<Record<ConceptRuleKey, ObservedConcept[]>>;
  regions: PlaceRegion[];
}

export function RulesView() {
  const loaded = createMemo(async (): Promise<Loaded> => {
    formVersion();
    const [answer, observed, regions] = await Promise.all([
      api<ProfileAnswer>("/api/pipeline/profile"),
      api<Partial<Record<ConceptRuleKey, ObservedConcept[]>>>("/api/pipeline/occupations?days=30"),
      api<PlaceRegion[]>("/api/places"),
    ]);
    return { answer, observed, regions };
  });

  return (
    <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
      <Loading fallback={<p class="note">Loading…</p>}>
        <RulesForm loaded={loaded()} />
      </Loading>
    </Errored>
  );
}

const TEXT_FIELDS = [
  { key: "titleRequire", label: "Title must contain one of", hint: "One word or phrase per line." },
  { key: "titleExclude", label: "Title must not contain", hint: "One per line." },
  { key: "descriptionRequire", label: "Description must contain one of", hint: "Needs the ad's details, fetched for ads that pass the rest." },
  { key: "descriptionExclude", label: "Description must not contain", hint: "One per line." },
  { key: "excludeEmployers", label: "Employers to exclude", hint: "Names or organisation numbers, one per line." },
] as const;

type TextKey = (typeof TEXT_FIELDS)[number]["key"];

function textsOf(p: Profile): Record<TextKey, string> {
  return {
    titleRequire: listToLines(p.title.require),
    titleExclude: listToLines(p.title.exclude),
    descriptionRequire: listToLines(p.description.require),
    descriptionExclude: listToLines(p.description.exclude),
    excludeEmployers: listToLines(p.excludeEmployers),
  };
}

function RulesForm(props: { loaded: Loaded }) {
  const initial = () => normalizeProfile(props.loaded.answer.profile);
  // Places, hours, concepts and switches change on click; the keyword lists are kept as typed and read when needed.
  const [base, setBase] = createSignal<Profile>(initial);
  const [texts, setTexts] = createSignal<Record<TextKey, string>>(() => textsOf(initial()));
  const [previewed, setPreviewed] = createSignal<string | undefined>();
  const [preview, setPreview] = createSignal<Preview | undefined>();
  const [previewDays, setPreviewDays] = createSignal(30);
  const [rerunDays, setRerunDays] = createSignal(30);
  const [note, setNote] = createSignal("");

  const profile = createMemo<Profile>(() => {
    const t = texts();
    return {
      ...base(),
      title: { require: linesToList(t.titleRequire), exclude: linesToList(t.titleExclude) },
      description: { require: linesToList(t.descriptionRequire), exclude: linesToList(t.descriptionExclude) },
      excludeEmployers: linesToList(t.excludeEmployers),
    };
  });
  const problems = createMemo(() => profileProblems(profile()));
  const json = createMemo(() => JSON.stringify(profile()));
  const stale = () => previewed() !== undefined && previewed() !== json();
  const version = () => props.loaded.answer.version;

  const change = (update: (p: Profile) => Profile) => setBase((p) => update(p));

  const runPreview = async () => {
    const body = { profile: profile(), days: previewDays() };
    const snapshot = json();
    try {
      setPreview(await api<Preview>("/api/pipeline/profile/preview", body));
      setPreviewed(snapshot);
    } catch (error) {
      failed(error);
    }
  };

  const save = async () => {
    if (json() !== previewed()) return;
    try {
      const answer = await api<{ version: number }>("/api/pipeline/profile", {
        profile: profile(),
        baseVersion: version(),
        note: note().trim() === "" ? undefined : note().trim(),
      });
      say(`Saved as rules version ${answer.version}. New ads are decided with them; use Re-run for earlier ones.`);
      setNote("");
      setPreview(undefined);
      setPreviewed(undefined);
      reloadForms();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) say(error.message, { error: true });
      else failed(error);
    }
  };

  const rerun = async () => {
    const days = rerunDays();
    if (!window.confirm(`Decide again, with the saved rules, the untouched ads of the last ${days} days?`)) return;
    try {
      const answer = await api<{ changed: number; added: number }>("/api/pipeline/profile/rerun", { days });
      say(`${answer.changed} ads moved, ${answer.added} earlier ads taken in (their details are being fetched).`);
      reloadForms();
    } catch (error) {
      failed(error);
    }
  };

  const exportRules = () => {
    const blob = new Blob([JSON.stringify(profile(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = profileFileName(version(), Date.now());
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
      const imported = normalizeProfile(JSON.parse(await file.text()));
      setBase(imported);
      setTexts(textsOf(imported));
      setPreviewed(undefined);
      setPreview(undefined);
      say("Loaded into the form. Preview, then save to use it.");
    } catch {
      say("That file is not a rules file.", { error: true });
    }
  };

  return (
    <div class="stack">
      <p class="muted small">
        {version() === 0
          ? "No rules saved yet. Nothing enters the pipeline until rules are saved; ads downloaded before then are not taken in."
          : `Rules version ${version()}, saved ${whenText(props.loaded.answer.savedUtc, Date.now())}.`}
      </p>

      <h3>Places</h3>
      <PlacePicker places={base().places} regions={props.loaded.regions} onChange={(places) => change((p) => ({ ...p, places }))} />

      <h3>Working hours</h3>
      <div class="chips">
        <For each={WORKTIMES}>
          {(w) => (
            <button
              type="button"
              class="chip"
              aria-pressed={aria(base().worktime.includes(w.id))}
              onClick={() => change((p) => ({ ...p, worktime: toggleWorktime(p.worktime, w.id) }))}
            >
              {w.label}
            </button>
          )}
        </For>
      </div>

      <h3>Words and employers</h3>
      <For each={TEXT_FIELDS}>
        {(f) => (
          <label class="field">
            <span>{f.label}</span>
            <span class="muted small">
              {f.hint} At most {MAX_KEYWORD} characters each.
            </span>
            <textarea
              rows="3"
              spellcheck={false}
              value={texts()[f.key]}
              onInput={(e) => {
                const value = e.currentTarget.value;
                setTexts((t) => ({ ...t, [f.key]: value }));
              }}
            />
          </label>
        )}
      </For>

      <h3>Requirements</h3>
      <label class="check">
        <input
          type="checkbox"
          checked={base().dropIfDrivingLicenceRequired}
          onChange={(e) => {
            const on = e.currentTarget.checked;
            change((p) => ({ ...p, dropIfDrivingLicenceRequired: on }));
          }}
        />
        <span>Drop ads that require a driving licence</span>
      </label>
      <label class="check">
        <input
          type="checkbox"
          checked={base().dropIfExperienceRequired}
          onChange={(e) => {
            const on = e.currentTarget.checked;
            change((p) => ({ ...p, dropIfExperienceRequired: on }));
          }}
        />
        <span>Drop ads that require experience</span>
      </label>

      <h3>Occupations and employment</h3>
      <For each={CONCEPT_RULE_KEYS}>
        {(key) => (
          <ConceptRuleEditor
            name={conceptRuleName(key)}
            mode={base()[key].mode}
            chosen={base()[key].concepts}
            observed={props.loaded.observed[key]}
            onMode={(mode) => change((p) => ({ ...p, [key]: { ...p[key], mode } }))}
            onToggle={(concept, on) => change((p) => ({ ...p, [key]: toggleConcept(p[key], concept, on) }))}
          />
        )}
      </For>

      <h3>Reposts</h3>
      <label class="check">
        <input
          type="checkbox"
          checked={base().repost.enabled}
          onChange={(e) => {
            const on = e.currentTarget.checked;
            change((p) => ({ ...p, repost: { ...p.repost, enabled: on } }));
          }}
        />
        <span>Mark an ad as a repost when the same employer posted the same title within</span>
      </label>
      <label class="field inline">
        <input
          type="number"
          inputmode="numeric"
          min="1"
          max="365"
          value={base().repost.days}
          onInput={(e) => {
            const days = Number.parseInt(e.currentTarget.value, 10);
            change((p) => ({ ...p, repost: { ...p.repost, days } }));
          }}
        />
        <span>days</span>
      </label>

      <Show when={problems().length > 0}>
        <ul class="problems">
          <For each={problems()}>{(p) => <li>{p}</li>}</For>
        </ul>
      </Show>

      <h3>Test and save</h3>
      <label class="field inline">
        <span>Test on the last</span>
        <input type="number" inputmode="numeric" min="1" max={MAX_DAYS} value={previewDays()} onInput={(e) => setPreviewDays(Number.parseInt(e.currentTarget.value, 10))} />
        <span>days</span>
      </label>
      <button type="button" class="button" disabled={problems().length > 0} onClick={runPreview}>
        Preview
      </button>
      <Show when={preview()}>{(p) => <PreviewView p={p()} stale={stale()} />}</Show>
      <label class="field">
        <span>What changed (optional)</span>
        <input type="text" maxlength="200" value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
      </label>
      <button type="button" class="button primary" disabled={problems().length > 0 || json() !== previewed()} onClick={save}>
        Save these rules
      </button>
      <p class="muted small">Save is enabled once the current rules have been previewed.</p>

      <h3>Re-run</h3>
      <label class="field inline">
        <span>Decide again the untouched ads of the last</span>
        <input type="number" inputmode="numeric" min="1" max={MAX_DAYS} value={rerunDays()} onInput={(e) => setRerunDays(Number.parseInt(e.currentTarget.value, 10))} />
        <span>days</span>
      </label>
      <button type="button" class="button" disabled={version() === 0} onClick={rerun}>
        Re-run with the saved rules
      </button>

      <h3>File</h3>
      <div class="actions">
        <button type="button" class="button" onClick={exportRules}>
          Export rules
        </button>
        <label class="button">
          Import rules…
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
    </div>
  );
}

function PlacePicker(props: { places: Places; regions: PlaceRegion[]; onChange: (places: Places) => void }) {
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

  return (
    <div class="places">
      <p class="small">
        <strong>{placeSummary(props.places, props.regions)}</strong>
      </p>
      <label class="check">
        <input type="checkbox" checked={props.places.allSweden} onChange={(e) => props.onChange(setAllSweden(props.places, e.currentTarget.checked))} />
        <span>All of Sweden (also ads without a place)</span>
      </label>
      <input type="search" placeholder="Find a län or municipality" aria-label="Find a place" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
      <ul class="place-tree">
        <For each={visible()}>
          {(v) => {
            const region = v.region;
            const selected = () => props.places.regions.includes(region.id);
            const partial = () => !selected() && region.municipalities.some((m) => props.places.municipalities.includes(m.id));
            const expanded = () => v.expand || open().has(region.id);
            return (
              <li>
                <div class="region-row">
                  <label class="check">
                    <input
                      type="checkbox"
                      checked={props.places.allSweden || selected()}
                      disabled={props.places.allSweden}
                      prop:indeterminate={partial()}
                      onChange={(e) => props.onChange(setRegion(props.places, region, e.currentTarget.checked))}
                    />
                    <span>{region.label}</span>
                  </label>
                  <button
                    type="button"
                    class="link-button"
                    aria-expanded={aria(expanded())}
                    onClick={() =>
                      setOpen((s) => {
                        const next = new Set(s);
                        if (next.has(region.id)) next.delete(region.id);
                        else next.add(region.id);
                        return next;
                      })
                    }
                  >
                    {expanded() ? "Hide" : "Municipalities"}
                  </button>
                </div>
                <Show when={expanded()}>
                  <ul class="municipalities">
                    <For each={v.municipalities}>
                      {(m) => {
                        const covered = () => props.places.allSweden || selected();
                        return (
                          <li>
                            <label class="check">
                              <input
                                type="checkbox"
                                checked={covered() || props.places.municipalities.includes(m.id)}
                                disabled={covered()}
                                onChange={(e) => props.onChange(setMunicipality(props.places, m.id, e.currentTarget.checked))}
                              />
                              <span>{m.label}</span>
                            </label>
                          </li>
                        );
                      }}
                    </For>
                  </ul>
                </Show>
              </li>
            );
          }}
        </For>
      </ul>
    </div>
  );
}

function ConceptRuleEditor(props: {
  name: string;
  mode: ConceptMode;
  chosen: { id: string; label: string }[];
  observed: ObservedConcept[] | undefined;
  onMode: (mode: ConceptMode) => void;
  onToggle: (concept: { id: string; label: string }, on: boolean) => void;
}) {
  const [id, setId] = createSignal("");
  const choices = () => conceptChoices(props.observed, props.chosen);
  const summary = () => (props.mode === "off" ? "off" : `${props.mode === "keepOnly" ? "keep only" : "drop"} ${props.chosen.length}`);

  return (
    <details class="concept-rule" open={props.mode !== "off"}>
      <summary>
        {props.name} <span class="muted small">({summary()})</span>
      </summary>
      <label class="field">
        <span>Rule</span>
        <select value={props.mode} onChange={(e) => props.onMode(e.currentTarget.value as ConceptMode)}>
          <option value="off">Off</option>
          <option value="keepOnly">Keep only these</option>
          <option value="exclude">Drop these</option>
        </select>
      </label>
      <Show when={choices().length > 0} fallback={<p class="muted small">None seen in the last 30 days yet.</p>}>
        <ul class="concepts">
          <For each={choices()}>
            {(c) => (
              <li>
                <label class="check">
                  <input type="checkbox" checked={props.chosen.some((x) => x.id === c.id)} onChange={(e) => props.onToggle(c, e.currentTarget.checked)} />
                  <span>{c.count > 0 ? `${c.label} (${c.count})` : `${c.label} (not seen lately)`}</span>
                </label>
              </li>
            )}
          </For>
        </ul>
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
          Add
        </button>
      </div>
    </details>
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
    <div class={props.stale ? "callout stale" : "callout"}>
      <h4>Preview: last {props.p.days} days</h4>
      <Show when={props.stale}>
        <p class="warn-text small">The rules changed after this preview: preview again before saving.</p>
      </Show>
      <dl class="facts">
        <For each={summary()}>
          {(row) => (
            <>
              <dt>{row[0]}</dt>
              <dd>{row[1]}</dd>
            </>
          )}
        </For>
      </dl>
      <Counts title="Dropped by rule" counts={props.p.perRule} />
      <Samples title="Examples kept" samples={props.p.keptSamples} />
      <Samples title="Examples dropped" samples={props.p.droppedSamples} />
      <Show when={props.p.earlier.ads > 0}>
        <h4>Earlier ads not in the pipeline: {props.p.earlier.ads}</h4>
        <p class="muted small">
          An estimate on title, place, hours and employer name only: occupation, employment, licence, experience, description and repost rules need
          details, which a re-run fetches.
        </p>
        <dl class="facts">
          <dt>Would be kept</dt>
          <dd>{props.p.earlier.kept}</dd>
        </dl>
        <Counts title="Dropped" counts={props.p.earlier.perRule} />
        <Samples title="Examples dropped" samples={props.p.earlier.droppedSamples} />
      </Show>
      <p class="muted small">Nothing has changed yet. Save to use these rules for new ads; re-run to apply them to earlier ones.</p>
    </div>
  );
}

function Counts(props: { title: string; counts: RuleCount[] }) {
  return (
    <Show when={props.counts.length > 0}>
      <h4>{props.title}</h4>
      <dl class="facts">
        <For each={props.counts}>
          {(r) => (
            <>
              <dt>{r.name}</dt>
              <dd>{r.count}</dd>
            </>
          )}
        </For>
      </dl>
    </Show>
  );
}

function Samples(props: { title: string; samples: PreviewSample[] }) {
  return (
    <Show when={props.samples.length > 0}>
      <h4>{props.title}</h4>
      <ul class="plain-list small">
        <For each={props.samples}>
          {(s) => (
            <li>
              <strong>{s.headline}</strong> <span class="muted">{[s.employer, s.place].filter(Boolean).join(" · ")}</span>
              <div>{s.reason}</div>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
