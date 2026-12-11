// Settings: this device's appearance, and the server's storage, downloads and the PC's scripts.
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger,
} from "@ui-sdk/solid/alert-dialog";
import { For, Show, createMemo, createSignal } from "solid-js";
import { api } from "./api";
import { Icon, type IconName } from "./Icon";
import { RETENTION_FIELDS, ageText, bytesText, planLines, retentionProblems } from "./logic";
import { to } from "./nav";
import { Callout, Facts, Load, PageHeader, Section } from "./Page";
import { useStatus } from "./Shell";
import { download, epoch, failed, now, reload, say } from "./state";
import { DARK_THEMES, LIGHT_THEMES, setThemeChoice, themeChoice, type Mode, type ThemeInfo } from "./theme";
import type { PrunePlan, RetentionPolicy, Storage, TranslationMode, TranslationSetting } from "./types";

// ---- Appearance --------------------------------------------------------------------------------------------------

const MODES: { value: Mode; label: string; icon: IconName }[] = [
  { value: "system", label: "System", icon: "monitor" },
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
];

export function AppearancePage() {
  return (
    <>
      <PageHeader
        title="Appearance"
        back={{ href: to("/settings"), label: "Settings" }}
        lead="Saved on this device only. System follows the device's own light or dark setting; each has its own colour theme."
      />
      <Section title="Mode">
        <div class="segmented wide" role="radiogroup" aria-label="Mode">
          <For each={MODES}>
            {(m) => (
              <label class="segment">
                <input type="radio" name="theme-mode" value={m.value} checked={themeChoice().mode === m.value} onChange={() => setThemeChoice({ mode: m.value })} />
                <span>
                  <Icon name={m.icon} size={16} />
                  {m.label}
                </span>
              </label>
            )}
          </For>
        </div>
      </Section>
      <ThemePicker title="Light themes" mode="light" themes={LIGHT_THEMES} />
      <ThemePicker title="Dark themes" mode="dark" themes={DARK_THEMES} />
    </>
  );
}

function ThemePicker(props: { title: string; mode: "light" | "dark"; themes: readonly ThemeInfo[] }) {
  const chosen = () => themeChoice()[props.mode];
  const pick = (name: string) => {
    // Choosing a palette shows it: in System mode the other mode's palette would not be visible, so switch to it.
    const mode = themeChoice().mode;
    const showing = mode === "system" ? (document.documentElement.getAttribute("data-mode") ?? "light") : mode;
    setThemeChoice({ [props.mode]: name, ...(showing === props.mode ? {} : { mode: props.mode }) });
  };
  return (
    <Section title={props.title}>
      <div class="swatches" role="radiogroup" aria-label={props.title}>
        <For each={props.themes}>
          {(t) => (
            <label class="swatch-card" data-theme={`${props.mode}-${t.name}`}>
              <input type="radio" name={`theme-${props.mode}`} value={t.name} checked={chosen() === t.name} onChange={() => pick(t.name)} />
              <span class="swatch-preview" aria-hidden="true">
                <span class="swatch-bar" />
                <span class="swatch-surface">
                  <span class="swatch-line strong" />
                  <span class="swatch-line" />
                  <span class="swatch-pill" />
                </span>
              </span>
              <span class="swatch-name">
                <strong>{t.label}</strong>
                <span class="muted small block">{t.note}</span>
              </span>
              <span class="swatch-check" aria-hidden="true">
                <Icon name="check" size={16} />
              </span>
            </label>
          )}
        </For>
      </div>
    </Section>
  );
}

// ---- Storage -----------------------------------------------------------------------------------------------------

function useStorage() {
  return createMemo(async () => {
    epoch();
    return api<Storage>("/api/pipeline/storage");
  });
}

export function StoragePage() {
  const storage = useStorage();
  return (
    <>
      <PageHeader title="Storage" back={{ href: to("/settings"), label: "Settings" }} lead="Space used on this server and in Postgres, how long old ads are kept, and clearing." />
      <Load rows={5}>
        <StorageBody s={storage()} />
      </Load>
    </>
  );
}

function StorageBody(props: { s: Storage }) {
  const rows = () => {
    const s = props.s;
    const n = (key: string) => (s.rows[key] ?? 0).toLocaleString("sv-SE");
    return [
      ["Ad cache (this server's disk)", `${bytesText(s.cacheBytes)} · ${s.cacheAds.toLocaleString("sv-SE")} current ads`],
      [`Pipeline (Postgres schema “${s.pipelineSchema}”)`, `${bytesText(s.pipelineBytes)} · ${n("candidates")} ads, ${n("actedOn")} acted on`],
      ["Applied log", `${n("applied")} ${s.rows["applied"] === 1 ? "entry" : "entries"}`],
      ["Logs", bytesText(s.logBytes)],
      ["Free on this server's disk", s.freeBytes === undefined ? "unknown" : `${bytesText(s.freeBytes)} (intake pauses below ${bytesText(s.minFreeBytes)})`],
      ["Last pruning", s.lastPruneUtc ? ageText(s.lastPruneUtc, now()) : "not yet"],
    ] as const;
  };

  return (
    <div class="stack">
      <Section title="Space">
        <Facts rows={rows()} />
        <p class="muted small">The free space of the Postgres volume can't be seen from here: check it on the server that runs Supabase.</p>
      </Section>
      <Retention current={props.s.retention} />
      <Clear />
      <Maintenance />
    </div>
  );
}

function Retention(props: { current: RetentionPolicy }) {
  const [policy, setPolicy] = createSignal<RetentionPolicy>(() => ({ ...props.current }));
  const problems = () => retentionProblems(policy());
  const changed = () => RETENTION_FIELDS.some(([key]) => policy()[key] !== props.current[key]);

  const save = async () => {
    if (problems().length > 0) {
      say(problems().join(" "), { error: true });
      return;
    }
    try {
      await api("/api/pipeline/storage/retention", policy());
      say("Retention saved.");
      reload();
    } catch (error) {
      failed(error);
    }
  };

  return (
    <Section title="Retention" description="Only ads you never acted on are pruned. Anything you prepared, skipped, labelled or applied to is kept with its full text.">
      <div class="field-grid">
        <For each={RETENTION_FIELDS}>
          {([key, label]) => (
            <label class="field">
              <span class="field-label">{label} (days)</span>
              <input
                type="number"
                inputmode="numeric"
                min="1"
                max="3650"
                value={policy()[key]}
                onInput={(e) => {
                  const value = Number.parseInt(e.currentTarget.value, 10);
                  setPolicy((p) => ({ ...p, [key]: value }));
                }}
              />
            </label>
          )}
        </For>
      </div>
      <Show when={problems().length > 0}>
        <p class="danger-text small">{problems().join(" ")}</p>
      </Show>
      <div class="actions">
        <button type="button" class="button primary" disabled={!changed() || problems().length > 0} onClick={save}>
          Save retention
        </button>
      </div>
    </Section>
  );
}

function Clear() {
  const [includeUnexported, setIncludeUnexported] = createSignal(false);
  const [plan, setPlan] = createSignal<PrunePlan | undefined>();

  const showPlan = async (include: boolean) => {
    try {
      setPlan(await api<PrunePlan>(`/api/pipeline/storage/clear-preview${include ? "?includeUnexported=1" : ""}`));
    } catch (error) {
      failed(error);
    }
  };

  const clear = async () => {
    try {
      const done = await api<PrunePlan>("/api/pipeline/storage/clear", { includeUnexported: includeUnexported() });
      const lines = planLines(done);
      say(lines.length > 0 ? `Deleted: ${lines.join("; ")}.` : "Nothing was deleted.");
      setPlan(undefined);
      setIncludeUnexported(false);
      reload();
    } catch (error) {
      failed(error);
    }
  };

  return (
    <Section title="Clear old ads now" description="Prunes now what retention would prune later. See what would go first.">
      <div class="actions">
        <button type="button" class="button" onClick={() => showPlan(includeUnexported())}>
          <Icon name="eye" size={16} />
          What would go?
        </button>
      </div>
      <Show when={plan()}>
        {(p) => (
          <div class="inset stack">
            <ul class="plain-list small">
              <For each={planLines(p()).length > 0 ? planLines(p()) : ["Nothing is old enough to delete."]}>{(line) => <li>{line}</li>}</For>
            </ul>
            <Show when={p().heldBackUnexported > 0 || includeUnexported()}>
              <label class="check">
                <input
                  type="checkbox"
                  checked={includeUnexported()}
                  onChange={(e) => {
                    const on = e.currentTarget.checked;
                    setIncludeUnexported(on);
                    void showPlan(on);
                  }}
                />
                <span>Also delete {p().heldBackUnexported} rows that are not in an export yet (download an export first to keep them)</span>
              </label>
            </Show>
            <AlertDialog>
              <AlertDialogTrigger class="button danger" disabled={planLines(p()).length === 0}>
                Delete these now…
              </AlertDialogTrigger>
              <AlertDialogBackdrop class="dialog-backdrop" />
              <AlertDialogContent class="dialog">
                <AlertDialogTitle class="dialog-title">Delete these now?</AlertDialogTitle>
                <AlertDialogDescription>{planLines(p()).join("; ")}. This can't be undone.</AlertDialogDescription>
                <div class="dialog-actions">
                  <AlertDialogClose class="button">Cancel</AlertDialogClose>
                  <AlertDialogClose class="button danger" action={clear}>
                    Delete
                  </AlertDialogClose>
                </div>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        )}
      </Show>
    </Section>
  );
}

function Maintenance() {
  const [confirm, setConfirm] = createSignal("");

  const clearLogs = async () => {
    try {
      await api("/api/pipeline/storage/clear-logs", {});
      say("Logs cleared.");
      reload();
    } catch (error) {
      failed(error);
    }
  };

  const resetCache = async () => {
    try {
      await api("/api/pipeline/storage/reset-cache", { confirm: "reset" });
      setConfirm("");
      say("The server is restarting and downloads all current ads again. Reload this page in a minute.");
    } catch (error) {
      failed(error);
    }
  };

  return (
    <Section title="Maintenance">
      <div class="actions">
        <button type="button" class="button" onClick={clearLogs}>
          Clear logs
        </button>
      </div>
      <div class="danger-zone">
        <p class="small">
          <strong>Reset the ad cache.</strong> Deletes this server's copy of all current ads and downloads them again after a restart. Your pipeline in
          Postgres is not touched. Type “reset” to enable it.
        </p>
        <div class="field inline">
          <input type="text" autocomplete="off" aria-label="Type reset to confirm" placeholder="reset" value={confirm()} onInput={(e) => setConfirm(e.currentTarget.value)} />
          <button type="button" class="button danger" disabled={confirm().trim() !== "reset"} onClick={resetCache}>
            Reset the ad cache
          </button>
        </div>
      </div>
    </Section>
  );
}

// ---- Downloads ---------------------------------------------------------------------------------------------------

export function DownloadsPage() {
  const storage = useStorage();
  const items: { kind: "export" | "dataset" | "activity"; icon: IconName; title: string; text: string }[] = [
    {
      kind: "export",
      icon: "database",
      title: "Export everything (ZIP)",
      text: "Every table, the data set and the activity report, with checksums. This is the backup; it can be restored into an empty schema.",
    },
    { kind: "dataset", icon: "list", title: "Data set (JSON Lines)", text: "One line per decision, with the ad, every rating and the history." },
    { kind: "activity", icon: "papers", title: "Activity report (CSV)", text: "Your applications and what happened, for a spreadsheet." },
  ];
  return (
    <>
      <PageHeader title="Downloads" back={{ href: to("/settings"), label: "Settings" }} lead="Each download is a one-time link the browser saves." />
      <Load rows={1}>
        <Show
          when={storage().unexportedChanges}
          fallback={
            <Callout tone="ok">
              Everything is in the last export ({storage().lastExportUtc ? `${ageText(storage().lastExportUtc, now())}, ${bytesText(storage().lastExportBytes)}` : "never"}).
            </Callout>
          }
        >
          <Callout tone="warn">
            There are changes since the last export{storage().lastExportUtc ? ` (${ageText(storage().lastExportUtc, now())})` : ""}.
          </Callout>
        </Show>
      </Load>
      <ul class="download-list">
        <For each={items}>
          {(item) => (
            <li class="download-row">
              <span class="rule-icon">
                <Icon name={item.icon} />
              </span>
              <span class="rule-text">
                <strong>{item.title}</strong>
                <span class="muted small">{item.text}</span>
              </span>
              <button
                type="button"
                class={item.kind === "export" ? "button primary" : "button"}
                onClick={() => {
                  void download(item.kind);
                  if (item.kind === "export") setTimeout(reload, 5000);
                }}
              >
                <Icon name="download" size={16} />
                Download
              </button>
            </li>
          )}
        </For>
      </ul>
    </>
  );
}

// ---- The PC ------------------------------------------------------------------------------------------------------

export function PcPage() {
  const status = useStatus();
  const names = { triage: "Rating script", documents: "Papers script", backup: "Backup script" };
  return (
    <>
      <PageHeader
        title="The PC"
        back={{ href: to("/settings"), label: "Settings" }}
        lead="The scripts on your PC rate ads, write papers and keep a backup. This is when each last checked in."
      />
      <Load rows={3}>
        <Section>
          <Facts
            rows={[
              ["Ads refreshed", ageText(status().lastRefreshUtc, now())],
              ["PC last seen", ageText(status().pcLastSeenUtc, now())],
              ...(Object.entries(names) as [string, string][]).map(([scope, name]) => [name, ageText(status().workers[scope], now())] as const),
              ["Last export", ageText(status().lastExportUtc, now())],
            ]}
          />
        </Section>
      </Load>
    </>
  );
}

// ---- English -----------------------------------------------------------------------------------------------------

const TRANSLATION_MODES: { value: TranslationMode; label: string; hint: string }[] = [
  { value: "off", label: "Off", hint: "Everything in Swedish, as published. Nothing is sent to DeepL." },
  { value: "titles", label: "Titles only", hint: "Titles in the lists and the ad in English; an opened ad's text in Swedish." },
  {
    value: "all",
    label: "Titles and descriptions",
    hint: "Titles, and an ad's text when you open it. Texts are translated only when opened, and the same text never twice.",
  },
];

export function EnglishPage() {
  const setting = createMemo(async () => {
    epoch();
    return api<TranslationSetting>("/api/pipeline/translation");
  });
  return (
    <>
      <PageHeader
        title="English"
        back={{ href: to("/settings"), label: "Settings" }}
        lead="Ads translated from Swedish to English by DeepL. Each ad has a switch back to the original Swedish. Filters and searches still match the Swedish."
      />
      <Load rows={4}>
        <EnglishForm current={setting()} />
      </Load>
    </>
  );
}

function EnglishForm(props: { current: TranslationSetting }) {
  const [mode, setMode] = createSignal<TranslationMode>(() => props.current.mode);
  const [saving, setSaving] = createSignal(false);
  const save = async () => {
    setSaving(true);
    try {
      await api("/api/pipeline/translation", { mode: mode() });
      say("English setting saved.");
      reload();
    } catch (error) {
      failed(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="stack">
      <Show when={!props.current.available}>
        <Callout tone="info" title="No DeepL key on the server">
          Translation needs a DeepL key: set ARBETSWATCH_DEEPL_KEY in the server's environment and restart it. Until then ads show in Swedish.
        </Callout>
      </Show>
      <Show when={props.current.available && props.current.health === "quota"}>
        <Callout tone="warn" title="This month's characters are used up">
          Ads show in Swedish until DeepL's month starts again. Translations already made still show.
        </Callout>
      </Show>
      <Show when={props.current.available && props.current.health === "invalid"}>
        <Callout tone="danger" title="DeepL refused the key">
          Check ARBETSWATCH_DEEPL_KEY on the server and restart it. Ads show in Swedish meanwhile.
        </Callout>
      </Show>
      <Section title="Translate">
        <div role="radiogroup" aria-label="Translate" class="option-list">
          <For each={TRANSLATION_MODES}>
            {(m) => (
              <label class="option-card" data-disabled={props.current.available ? undefined : ""}>
                <input
                  type="radio"
                  name="translate"
                  value={m.value}
                  checked={mode() === m.value}
                  disabled={!props.current.available}
                  onChange={() => setMode(m.value)}
                />
                <span>
                  <strong>{m.label}</strong>
                  <span class="muted small block">{m.hint}</span>
                </span>
              </label>
            )}
          </For>
        </div>
        <div class="actions">
          <button type="button" class="button primary" disabled={!props.current.available || saving() || mode() === props.current.mode} onClick={save}>
            {saving() ? "Saving…" : "Save"}
          </button>
        </div>
      </Section>
      <Show when={props.current.available}>
        <Section title="This month at DeepL">
          <Show
            when={props.current.usage}
            fallback={<p class="muted small">DeepL didn't say how much is used: it may be unreachable just now, or the key was refused.</p>}
          >
            {(u) => <UsageView used={u().used} limit={u().limit} />}
          </Show>
        </Section>
      </Show>
    </div>
  );
}

function UsageView(props: { used: number; limit: number }) {
  const share = () => (props.limit > 0 ? Math.min(100, Math.round((props.used / props.limit) * 100)) : 0);
  return (
    <>
      <p>
        {props.used.toLocaleString("sv-SE")} of {props.limit > 0 ? props.limit.toLocaleString("sv-SE") : "unlimited"} characters
        {props.limit > 0 ? ` (${share()} %)` : ""}
      </p>
      <Show when={props.limit > 0}>
        <progress class="usage-bar" max={props.limit} value={Math.min(props.used, props.limit)} aria-label="DeepL characters used this month" />
      </Show>
      <p class="muted small">A free DeepL key has 500 000 characters a month. Only ad titles and texts are sent, never anything you wrote.</p>
    </>
  );
}
