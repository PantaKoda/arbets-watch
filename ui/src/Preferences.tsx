import { Errored, For, Loading, Show, createMemo, createSignal } from "solid-js";
import { ApiError, api, describe } from "./api";
import { whenText } from "./logic";
import { epoch, failed, formVersion, reloadForms, say } from "./state";
import type { PreferenceVersion, Preferences } from "./types";

const FIELDS = [
  { key: "wants", label: "What I want", hint: "Roles, tasks, tools, kinds of employer, places you like." },
  { key: "avoids", label: "What I don't want", hint: "Things that make an ad less interesting, but not impossible." },
  { key: "dealBreakers", label: "Deal-breakers", hint: "Anything that rules an ad out." },
] as const;

type Key = (typeof FIELDS)[number]["key"];

/** The preference text the rating script reads: three plain fields, versioned like the rules. */
export function PreferencesView() {
  const current = createMemo(async () => {
    formVersion();
    return api<Preferences>("/api/pipeline/preferences");
  });

  return (
    <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
      <Loading fallback={<p class="note">Loading…</p>}>
        <PreferencesForm current={current()} />
      </Loading>
    </Errored>
  );
}

function PreferencesForm(props: { current: Preferences }) {
  const [text, setText] = createSignal<Record<Key, string>>(() => ({
    wants: props.current.wants,
    avoids: props.current.avoids,
    dealBreakers: props.current.dealBreakers,
  }));
  const [note, setNote] = createSignal("");
  const [showVersions, setShowVersions] = createSignal(false);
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

  return (
    <div class="stack">
      <p class="callout warn-text">
        Stored on the server and sent to your rating script on the PC. Write nothing private here: no personal number, address, health or salary
        details.
      </p>
      <p class="muted small">
        {props.current.version === 0 ? "Not saved yet." : `Version ${props.current.version}, saved ${whenText(props.current.savedUtc, Date.now())}.`}
      </p>
      <For each={FIELDS}>
        {(f) => (
          <label class="field">
            <span>{f.label}</span>
            <span class="muted small">{f.hint}</span>
            <textarea
              rows="5"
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
        <span>What changed (optional)</span>
        <input type="text" maxlength="200" value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
      </label>
      <button type="button" class="button primary" disabled={!changed()} onClick={save}>
        Save as a new version
      </button>
      <button type="button" class="link-button" onClick={() => setShowVersions((v) => !v)}>
        {showVersions() ? "Hide earlier versions" : "Show earlier versions"}
      </button>
      <Show when={showVersions()}>
        <Versions />
      </Show>
    </div>
  );
}

function Versions() {
  const versions = createMemo(async () => {
    epoch();
    return api<PreferenceVersion[]>("/api/pipeline/preferences/versions");
  });
  return (
    <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
      <Loading fallback={<p class="note">Loading…</p>}>
        <ul class="plain-list">
          <For each={versions()}>
            {(v) => (
              <li>
                <details>
                  <summary>
                    Version {v.version}, {whenText(v.savedUtc, Date.now())}
                    {v.note ? ` — ${v.note}` : ""}
                  </summary>
                  <For each={FIELDS}>
                    {(f) => (
                      <>
                        <h4>{f.label}</h4>
                        <p class="pre small">{v[f.key] || "—"}</p>
                      </>
                    )}
                  </For>
                </details>
              </li>
            )}
          </For>
        </ul>
      </Loading>
    </Errored>
  );
}
