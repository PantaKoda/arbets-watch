import { Errored, For, Loading, Show, createMemo, createSignal } from "solid-js";
import { api, describe } from "./api";
import { RETENTION_FIELDS, ageText, bytesText, planLines, retentionProblems } from "./logic";
import { download, epoch, failed, reload, say } from "./state";
import type { PrunePlan, RetentionPolicy, Storage } from "./types";

export function StorageView() {
  const storage = createMemo(async () => {
    epoch();
    return api<Storage>("/api/pipeline/storage");
  });

  return (
    <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
      <Loading fallback={<p class="note">Loading…</p>}>
        <StorageBody s={storage()} />
      </Loading>
    </Errored>
  );
}

function StorageBody(props: { s: Storage }) {
  const rows = () => {
    const s = props.s;
    const n = (key: string) => (s.rows[key] ?? 0).toLocaleString("sv-SE");
    return [
      ["Ad cache (this server's disk)", `${bytesText(s.cacheBytes)} · ${s.cacheAds.toLocaleString("sv-SE")} current ads`],
      ["Pipeline (Postgres schema “" + s.pipelineSchema + "”)", `${bytesText(s.pipelineBytes)} · ${n("candidates")} ads, ${n("actedOn")} acted on`],
      ["Applied log", `${n("applied")} ${s.rows["applied"] === 1 ? "entry" : "entries"}`],
      ["Logs", bytesText(s.logBytes)],
      ["Free on this server's disk", s.freeBytes === undefined ? "unknown" : `${bytesText(s.freeBytes)} (intake pauses below ${bytesText(s.minFreeBytes)})`],
      ["Last export", s.lastExportUtc ? `${ageText(s.lastExportUtc, Date.now())} · ${bytesText(s.lastExportBytes)}` : "never"],
      ["Last pruning", s.lastPruneUtc ? ageText(s.lastPruneUtc, Date.now()) : "not yet"],
    ] as const;
  };

  return (
    <div class="stack">
      <dl class="facts">
        <For each={rows()}>
          {(row) => (
            <>
              <dt>{row[0]}</dt>
              <dd>{row[1]}</dd>
            </>
          )}
        </For>
      </dl>
      <p class="muted small">
        The free space of the Postgres volume can't be seen from here: check it on the server that runs Supabase.
      </p>

      <h3>Downloads</h3>
      <p class={props.s.unexportedChanges ? "small warn-text" : "small muted"}>
        {props.s.unexportedChanges ? "There are changes since the last export." : "Everything is in the last export."}
      </p>
      <div class="actions">
        <button
          type="button"
          class="button primary"
          onClick={() => {
            void download("export");
            setTimeout(reload, 5000);
          }}
        >
          Export everything (ZIP)
        </button>
        <button type="button" class="button" onClick={() => download("dataset")}>
          Data set (JSON Lines)
        </button>
        <button type="button" class="button" onClick={() => download("activity")}>
          Activity report (CSV)
        </button>
      </div>
      <p class="muted small">
        The export holds every table, the data set and the activity report, with checksums; it is the backup and can be restored into an empty schema.
        The data set has one line per decision, with the ad, every rating and the history.
      </p>

      <Retention current={props.s.retention} />
      <Clear />
      <Maintenance />
    </div>
  );
}

function Retention(props: { current: RetentionPolicy }) {
  const [policy, setPolicy] = createSignal<RetentionPolicy>(() => ({ ...props.current }));

  const save = async () => {
    const p = policy();
    const problems = retentionProblems(p);
    if (problems.length > 0) {
      say(problems.join(" "), { error: true });
      return;
    }
    try {
      await api("/api/pipeline/storage/retention", p);
      say("Retention saved.");
      reload();
    } catch (error) {
      failed(error);
    }
  };

  return (
    <>
      <h3>Retention</h3>
      <p class="muted small">Only ads you never acted on are pruned. Anything you prepared, skipped, labelled or applied to is kept with its full text.</p>
      <For each={RETENTION_FIELDS}>
        {([key, label]) => (
          <label class="field">
            <span>{label} (days)</span>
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
      <button type="button" class="button" onClick={save}>
        Save retention
      </button>
    </>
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
    <>
      <h3>Clear old ads now</h3>
      <button type="button" class="button" onClick={() => showPlan(includeUnexported())}>
        What would go?
      </button>
      <Show when={plan()}>
        {(p) => (
          <div class="callout">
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
                <span>
                  Also delete {p().heldBackUnexported} rows that are not in an export yet (download an export first to keep them)
                </span>
              </label>
            </Show>
            <button type="button" class="button danger" disabled={planLines(p()).length === 0} onClick={clear}>
              Delete these now
            </button>
          </div>
        )}
      </Show>
    </>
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
    <>
      <h3>Maintenance</h3>
      <button type="button" class="button" onClick={clearLogs}>
        Clear logs
      </button>
      <p class="muted small">
        Resetting the ad cache deletes this server's copy of all current ads and downloads them again after a restart. Your pipeline in Postgres is not
        touched. Type “reset” to enable it.
      </p>
      <label class="field">
        <span>Confirm</span>
        <input type="text" autocomplete="off" value={confirm()} onInput={(e) => setConfirm(e.currentTarget.value)} />
      </label>
      <button type="button" class="button danger" disabled={confirm().trim() !== "reset"} onClick={resetCache}>
        Reset the ad cache
      </button>
    </>
  );
}
