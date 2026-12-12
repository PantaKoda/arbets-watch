// Rating: the preference text the PC's rating script reads (versioned), its earlier versions, and hiding low-rated ads.
import { For, Show, createMemo, createSignal } from "solid-js";
import { ApiError, api } from "./api";
import { Icon } from "./Icon";
import { ratingLabel, whenText } from "./logic";
import { to } from "./nav";
import { Callout, EmptyState, Load, PageHeader, Section } from "./Page";
import { epoch, failed, formVersion, now, reloadForms, say } from "./state";
import type { HideMode, PreferenceVersion, Preferences, Settings, WhatIf } from "./types";

const FIELDS = [
  { key: "wants", label: "What I want", hint: "A few sentences are enough — your Skip and Prepare clicks also teach the rating script." },
  { key: "avoids", label: "What I don't want", hint: "Things that make an ad less interesting, but not impossible." },
  { key: "dealBreakers", label: "Deal-breakers", hint: "Anything that rules an ad out." },
] as const;

const EXTRA_FIELDS = FIELDS.slice(1);

type Key = (typeof FIELDS)[number]["key"];

export function PreferencesPage() {
  const current = createMemo(async () => {
    formVersion();
    return api<Preferences>("/api/pipeline/preferences");
  });
  return (
    <>
      <PageHeader
        title="Preferences"
        back={{ href: to("/rating"), label: "Rating" }}
        lead="Plain words the rating script on the PC reads when it rates new ads. Each save is a new version; ratings record the version they used."
        actions={
          <a class="button quiet" href={to("/rating/versions")}>
            <Icon name="history" size={16} />
            Earlier versions
          </a>
        }
      />
      <Load rows={4}>
        <PreferencesForm current={current()} />
      </Load>
    </>
  );
}

function PreferencesForm(props: { current: Preferences }) {
  const [text, setText] = createSignal<Record<Key, string>>(() => ({
    wants: props.current.wants,
    avoids: props.current.avoids,
    dealBreakers: props.current.dealBreakers,
  }));
  const [note, setNote] = createSignal("");
  const changed = () => FIELDS.some((f) => text()[f.key] !== props.current[f.key]);

  const save = async () => {
    const body = { ...text(), baseVersion: props.current.version, note: note().trim() === "" ? undefined : note().trim() };
    try {
      const saved = await api<{ version: number }>("/api/pipeline/preferences", body);
      setNote("");
      say(`Saved as preferences version ${saved.version}. New ratings use it.`);
      reloadForms();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) say(error.message, { error: true });
      else failed(error);
    }
  };

  const hasExtra = () => props.current.avoids.trim() !== "" || props.current.dealBreakers.trim() !== "";

  return (
    <div class="stack">
      <Callout tone="warn" title="Write nothing private here">
        This is stored on the server and sent to your rating script: no personal number, address, health or salary details.
      </Callout>
      <Section>
        <p class="muted small">
          {props.current.version === 0 ? "Not saved yet." : `Version ${props.current.version}, saved ${whenText(props.current.savedUtc, now())}.`}
        </p>
        <label class="field">
          <span class="field-label">{FIELDS[0].label}</span>
          <span class="field-hint">{FIELDS[0].hint}</span>
          <textarea
            rows="4"
            maxlength={props.current.maxLength}
            value={text().wants}
            onInput={(e) => {
              const value = e.currentTarget.value;
              setText((t) => ({ ...t, wants: value }));
            }}
          />
        </label>
        <details class="disclosure inline-disclosure" open={hasExtra()}>
          <summary>
            <span class="disclosure-title">More details (optional)</span>
            <span class="muted small">What to avoid, deal-breakers, and version note</span>
            <Icon name="chevronDown" size={18} class="disclosure-chevron" />
          </summary>
          <div class="disclosure-body stack">
            <For each={EXTRA_FIELDS}>
              {(f) => (
                <label class="field">
                  <span class="field-label">{f.label}</span>
                  <span class="field-hint">{f.hint}</span>
                  <textarea
                    rows="3"
                    maxlength={props.current.maxLength}
                    value={text()[f.key]}
                    onInput={(e) => {
                      const value = e.currentTarget.value;
                      setText((t) => ({ ...t, [f.key]: value }));
                    }}
                  />
                </label>
              )}
            </For>
            <label class="field">
              <span class="field-label">What changed (optional)</span>
              <input type="text" maxlength="200" value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
            </label>
          </div>
        </details>
        <div class="actions">
          <button type="button" class="button primary" disabled={!changed()} onClick={save}>
            Save preferences
          </button>
        </div>
      </Section>
    </div>
  );
}

export function VersionsPage() {
  const versions = createMemo(async () => {
    epoch();
    return api<PreferenceVersion[]>("/api/pipeline/preferences/versions");
  });
  return (
    <>
      <PageHeader title="Earlier versions" back={{ href: to("/rating/preferences"), label: "Preferences" }} lead="Every saved version of the preferences, newest first." />
      <Load rows={3}>
        <Show
          when={versions().length > 0}
          fallback={
            <EmptyState icon="history" title="No versions yet" action={<a class="button" href={to("/rating/preferences")}>Write preferences</a>}>
              Saving the preferences makes version 1.
            </EmptyState>
          }
        >
          <ul class="version-list">
            <For each={versions()}>
              {(v) => (
                <li>
                  <details class="disclosure">
                    <summary>
                      <span class="disclosure-title">Version {v.version}</span>
                      <span class="muted small">
                        {whenText(v.savedUtc, now())}
                        {v.note ? ` · ${v.note}` : ""}
                      </span>
                      <Icon name="chevronDown" size={18} class="disclosure-chevron" />
                    </summary>
                    <div class="disclosure-body">
                      <For each={FIELDS}>
                        {(f) => (
                          <>
                            <h3>{f.label}</h3>
                            <p class="pre small">{v[f.key] || "—"}</p>
                          </>
                        )}
                      </For>
                    </div>
                  </details>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Load>
    </>
  );
}

const HIDE_MODES: { id: HideMode; label: string; hint: string }[] = [
  { id: "off", label: "Hide nothing", hint: "A “no” is only sorted last." },
  { id: "no", label: "Hide ads rated “no”", hint: "They move to Lists → Hidden by rating." },
  { id: "below", label: "Hide ads scored below…", hint: "Ads under the score move to Lists → Hidden by rating." },
];

/** Loads the settings once for a settings page; each page saves its own part along with the rest unchanged. */
function useSettings() {
  return createMemo(async () => {
    formVersion();
    return api<Settings>("/api/pipeline/settings");
  });
}

async function saveSettings(next: Settings, message: string): Promise<void> {
  try {
    await api("/api/pipeline/settings", { hideMode: next.hideMode, hideBelowScore: next.hideBelowScore, noReplyWeeks: next.noReplyWeeks });
    say(message);
    reloadForms();
  } catch (error) {
    failed(error);
  }
}

export function HidingPage() {
  const settings = useSettings();
  return (
    <>
      <PageHeader
        title="Hiding"
        back={{ href: to("/rating"), label: "Rating" }}
        lead="The rating only sorts To review unless you choose to hide. Hidden ads are never deleted, and acting on one keeps it."
      />
      <Load rows={4}>
        <HidingForm current={settings()} />
      </Load>
    </>
  );
}

function HidingForm(props: { current: Settings }) {
  const [mode, setMode] = createSignal<HideMode>(() => props.current.hideMode);
  const [score, setScore] = createSignal(() => props.current.hideBelowScore);
  const validScore = () => Number.isInteger(score()) && score() >= 0 && score() <= 100;
  const changed = () => mode() !== props.current.hideMode || (mode() === "below" && score() !== props.current.hideBelowScore);

  // What the chosen setting would have done to the ads already sent to Prepare papers.
  const whatIf = createMemo(async () => {
    const m = mode();
    const s = score();
    if (m === "below" && !(Number.isInteger(s) && s >= 0 && s <= 100)) return undefined;
    return api<WhatIf>(`/api/pipeline/settings/what-if?mode=${m}&score=${m === "below" ? s : 40}`);
  });

  return (
    <div class="stack">
      <Section title="Setting">
        <div role="radiogroup" aria-label="Hiding" class="option-list">
          <For each={HIDE_MODES}>
            {(m) => (
              <label class="option-card">
                <input type="radio" name="hide" value={m.id} checked={mode() === m.id} onChange={() => setMode(m.id)} />
                <span>
                  <strong>{m.label}</strong>
                  <span class="muted small block">{m.hint}</span>
                </span>
              </label>
            )}
          </For>
        </div>
        <Show when={mode() === "below"}>
          <label class="field inline">
            <span class="field-label">Score (0–100)</span>
            <input type="number" inputmode="numeric" min="0" max="100" value={score()} onInput={(e) => setScore(Number.parseInt(e.currentTarget.value, 10))} />
          </label>
        </Show>
        <div class="actions">
          <button
            type="button"
            class="button primary"
            disabled={!changed() || !validScore()}
            onClick={() => saveSettings({ ...props.current, hideMode: mode(), hideBelowScore: score() }, "Hiding saved.")}
          >
            Save
          </button>
        </div>
      </Section>
      <Section title="What it would have hidden">
        <Load rows={2} label="Counting…">
          <Show when={whatIf()} fallback={<p class="muted small">Enter a score from 0 to 100.</p>}>
            {(w) => <WhatIfView w={w()} />}
          </Show>
        </Load>
      </Section>
    </div>
  );
}

function WhatIfView(props: { w: WhatIf }) {
  return (
    <Show
      when={props.w.setting !== "off"}
      fallback={<p class="muted small">Hiding nothing: every ad stays in To review. Choose a setting to see what it would have hidden.</p>}
    >
      <p>
        Of the {props.w.prepared} ads you sent to Prepare papers ({props.w.rated} rated by then), this setting would have hidden <strong>{props.w.wouldHide}</strong>.
      </p>
      <Show when={props.w.items.length > 0}>
        <ul class="sample-list">
          <For each={props.w.items}>
            {(i) => (
              <li>
                <strong>{i.headline}</strong>
                {i.employer ? <span class="muted"> · {i.employer}</span> : ""}{" "}
                <span class="badge" data-verdict={i.verdict}>
                  {ratingLabel(i.verdict) ?? i.verdict}, {i.score}
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Show>
  );
}

export function ApplicationsPage() {
  const settings = useSettings();
  return (
    <>
      <PageHeader
        title="Applications"
        back={{ href: to("/settings"), label: "Settings" }}
        lead="When an application has had no answer for a while, it is suggested under Lists → No reply yet."
      />
      <Load rows={2}>
        <ApplicationsForm current={settings()} />
      </Load>
    </>
  );
}

function ApplicationsForm(props: { current: Settings }) {
  const [weeks, setWeeks] = createSignal(() => props.current.noReplyWeeks);
  const valid = () => Number.isInteger(weeks()) && weeks() >= 1 && weeks() <= 52;
  return (
    <Section>
      <label class="field inline">
        <span class="field-label">Suggest “no reply” after</span>
        <input type="number" inputmode="numeric" min="1" max="52" value={weeks()} onInput={(e) => setWeeks(Number.parseInt(e.currentTarget.value, 10))} />
        <span>weeks without an answer (1–52)</span>
      </label>
      <div class="actions">
        <button
          type="button"
          class="button primary"
          disabled={!valid() || weeks() === props.current.noReplyWeeks}
          onClick={() => saveSettings({ ...props.current, noReplyWeeks: weeks() }, "Saved.")}
        >
          Save
        </button>
      </div>
    </Section>
  );
}
