import { Errored, For, Loading, Show, createMemo, createSignal } from "solid-js";
import { api, describe } from "./api";
import { ageText, ratingLabel } from "./logic";
import { epoch, failed, formVersion, reloadForms, say } from "./state";
import type { HideMode, Settings, Status, WhatIf } from "./types";

const MODES: { id: HideMode; label: string; hint: string }[] = [
  { id: "off", label: "Hide nothing", hint: "A “no” is only sorted last." },
  { id: "no", label: "Hide ads rated “no”", hint: "They move to Lists → Hidden." },
  { id: "below", label: "Hide ads scored below…", hint: "Ads under the score move to Lists → Hidden." },
];

export function SettingsView() {
  const settings = createMemo(async () => {
    formVersion();
    return api<Settings>("/api/pipeline/settings");
  });

  return (
    <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
      <Loading fallback={<p class="note">Loading…</p>}>
        <SettingsForm current={settings()} />
        <Workers />
      </Loading>
    </Errored>
  );
}

function SettingsForm(props: { current: Settings }) {
  const [mode, setMode] = createSignal<HideMode>(() => props.current.hideMode);
  const [score, setScore] = createSignal(() => props.current.hideBelowScore);
  const [weeks, setWeeks] = createSignal(() => props.current.noReplyWeeks);
  const validScore = () => Number.isInteger(score()) && score() >= 0 && score() <= 100;
  const validWeeks = () => Number.isInteger(weeks()) && weeks() >= 1 && weeks() <= 52;
  const changed = () => mode() !== props.current.hideMode || score() !== props.current.hideBelowScore || weeks() !== props.current.noReplyWeeks;

  // What the chosen setting would have done to the ads already sent to Prepare papers.
  const whatIf = createMemo(async () => {
    const m = mode();
    const s = score();
    if (m === "below" && !(Number.isInteger(s) && s >= 0 && s <= 100)) return undefined;
    return api<WhatIf>(`/api/pipeline/settings/what-if?mode=${m}&score=${m === "below" ? s : 40}`);
  });

  const save = async () => {
    try {
      await api("/api/pipeline/settings", { hideMode: mode(), hideBelowScore: score(), noReplyWeeks: weeks() });
      say("Settings saved.");
      reloadForms();
    } catch (error) {
      failed(error);
    }
  };

  return (
    <div class="stack">
      <h3>Rating</h3>
      <p class="muted small">The rating only sorts To review unless you choose to hide. Hidden ads are never deleted, and acting on one keeps it.</p>
      <div role="radiogroup" aria-label="Hiding" class="stack tight">
        <For each={MODES}>
          {(m) => (
            <label class="check">
              <input type="radio" name="hide" value={m.id} checked={mode() === m.id} onChange={() => setMode(m.id)} />
              <span>
                {m.label}
                <span class="muted small"> {m.hint}</span>
              </span>
            </label>
          )}
        </For>
      </div>
      <Show when={mode() === "below"}>
        <label class="field">
          <span>Score (0–100)</span>
          <input type="number" inputmode="numeric" min="0" max="100" value={score()} onInput={(e) => setScore(Number.parseInt(e.currentTarget.value, 10))} />
        </label>
      </Show>

      <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
        <Loading fallback={<p class="note">Counting…</p>}>
          <Show when={whatIf()}>{(w) => <WhatIfView w={w()} />}</Show>
        </Loading>
      </Errored>

      <h3>Applications</h3>
      <label class="field">
        <span>Suggest “no reply” after this many weeks without an answer (1–52)</span>
        <input type="number" inputmode="numeric" min="1" max="52" value={weeks()} onInput={(e) => setWeeks(Number.parseInt(e.currentTarget.value, 10))} />
      </label>

      <button type="button" class="button primary" disabled={!changed() || !validScore() || !validWeeks()} onClick={save}>
        Save settings
      </button>
    </div>
  );
}

function WhatIfView(props: { w: WhatIf }) {
  return (
    <div class="callout">
      <Show
        when={props.w.setting !== "off"}
        fallback={<p class="small">Hiding nothing: every ad stays in To review. Choose a setting to see what it would have hidden.</p>}
      >
        <p class="small">
          Of the {props.w.prepared} ads you sent to Prepare papers ({props.w.rated} rated by then), this setting would have hidden{" "}
          <strong>{props.w.wouldHide}</strong>.
        </p>
        <Show when={props.w.items.length > 0}>
          <ul class="plain-list small">
            <For each={props.w.items}>
              {(i) => (
                <li>
                  {i.headline}
                  {i.employer ? ` · ${i.employer}` : ""}{" "}
                  <span class="muted">
                    ({ratingLabel(i.verdict) ?? i.verdict}, {i.score})
                  </span>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </div>
  );
}

function Workers() {
  const status = createMemo(async () => {
    epoch();
    return api<Status>("/api/pipeline/status");
  });
  const names: Record<string, string> = { triage: "Rating script", documents: "Papers script", backup: "Backup script" };
  return (
    <div class="stack">
      <h3>The PC</h3>
      <dl class="facts">
        <For each={Object.keys(names)}>
          {(scope) => (
            <>
              <dt>{names[scope]}</dt>
              <dd>last seen {ageText(status().workers[scope], Date.now())}</dd>
            </>
          )}
        </For>
      </dl>
    </div>
  );
}
