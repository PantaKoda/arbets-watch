import { For, Show, createSignal } from "solid-js";
import { api } from "./api";
import { MAX_EVENT_NOTE, OWNER_EVENTS, dateText, eventLabel, todayIso, whenText } from "./logic";
import { failed, reload, say } from "./state";
import type { AppEvent } from "./types";

/** The application history of one ad: dated events of the owner's, timestamped ones of the server's, and a form. */
export function History(props: { id: string; state: string; events: AppEvent[] }) {
  const base = () => `/api/pipeline/candidates/${encodeURIComponent(props.id)}/events`;

  return (
    <section class="detail-section">
      <h2>History</h2>
      <Show when={props.events.length > 0} fallback={<p class="muted small">Nothing recorded yet.</p>}>
        <ul class="timeline events">
          <For each={props.events}>{(event) => <EventRow event={event} base={base()} />}</For>
        </ul>
      </Show>
      <AddEvent base={base()} suggestApplied={props.state !== "applied"} />
    </section>
  );
}

function EventRow(props: { event: AppEvent; base: string }) {
  const [editing, setEditing] = createSignal(false);
  const [date, setDate] = createSignal(() => props.event.date ?? "");
  const [note, setNote] = createSignal(() => props.event.note ?? "");
  const owner = () => props.event.source === "owner";

  const save = async () => {
    try {
      await api(`${props.base}/${props.event.id}/edit`, { date: date(), note: note() });
      setEditing(false);
      say("Saved.");
      reload();
    } catch (error) {
      failed(error);
    }
  };

  const [confirming, setConfirming] = createSignal(false);
  const remove = async () => {
    setConfirming(false);
    try {
      await api(`${props.base}/${props.event.id}/remove`, {});
      say("Removed.");
      reload();
    } catch (error) {
      failed(error);
    }
  };

  return (
    <li class="event" data-source={props.event.source}>
      <div class="event-line">
        <span class="event-when">{owner() ? dateText(props.event.date) : whenText(props.event.atUtc, Date.now())}</span>
        <strong>{eventLabel(props.event.kind)}</strong>
        <Show when={owner() && !editing()}>
          <span class="event-tools">
            <button type="button" class="link-button" onClick={() => setEditing(true)}>
              Edit
            </button>
            <button type="button" class="link-button" onClick={() => setConfirming(true)}>
              Remove
            </button>
          </span>
        </Show>
      </div>
      <Show when={confirming()}>
        <div class="confirm-row" role="group" aria-label="Confirm removal">
          <span class="small">Remove “{eventLabel(props.event.kind)}” from the history?</span>
          <button type="button" class="button small danger" onClick={remove}>
            Remove
          </button>
          <button type="button" class="button small" onClick={() => setConfirming(false)}>
            Keep
          </button>
        </div>
      </Show>
      <Show when={!editing() && props.event.note}>{(text) => <p class="pre small">{text()}</p>}</Show>
      <Show when={editing()}>
        <div class="edit">
          <label class="field">
            <span class="field-label">Date</span>
            <input type="date" value={date()} max={todayIso(Date.now())} onInput={(e) => setDate(e.currentTarget.value)} />
          </label>
          <label class="field">
            <span class="field-label">Note</span>
            <textarea rows="2" maxlength={MAX_EVENT_NOTE} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
          </label>
          <div class="actions">
            <button type="button" class="button primary" onClick={save}>
              Save
            </button>
            <button type="button" class="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      </Show>
    </li>
  );
}

function AddEvent(props: { base: string; suggestApplied: boolean }) {
  const [open, setOpen] = createSignal(false);
  const [kind, setKind] = createSignal("interview");
  const [date, setDate] = createSignal(todayIso(Date.now()));
  const [note, setNote] = createSignal("");

  const add = async () => {
    const k = kind();
    const text = note().trim();
    if (k === "not_applying" && text === "") {
      say("Say why you decided not to apply.");
      return;
    }
    try {
      await api(props.base, { kind: k, date: date(), note: text === "" ? undefined : text });
      setOpen(false);
      setNote("");
      say(`${eventLabel(k)} recorded.`);
      reload();
    } catch (error) {
      failed(error);
    }
  };

  return (
    <Show
      when={open()}
      fallback={
        <button
          type="button"
          class="button"
          onClick={() => {
            setKind(props.suggestApplied ? "not_applying" : "interview");
            setDate(todayIso(Date.now()));
            setOpen(true);
          }}
        >
          Add to history…
        </button>
      }
    >
      <div class="edit">
        <label class="field">
          <span class="field-label">What happened</span>
          <select value={kind()} onChange={(e) => setKind(e.currentTarget.value)}>
            <For each={OWNER_EVENTS}>{(e) => <option value={e.id}>{e.label}</option>}</For>
          </select>
        </label>
        <label class="field">
          <span class="field-label">Date</span>
          <input type="date" value={date()} max={todayIso(Date.now())} onInput={(e) => setDate(e.currentTarget.value)} />
        </label>
        <label class="field">
          <span class="field-label">Note{kind() === "not_applying" ? " (why)" : " (optional)"}</span>
          <textarea rows="2" maxlength={MAX_EVENT_NOTE} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
        </label>
        <div class="actions">
          <button type="button" class="button primary" onClick={add}>
            Add
          </button>
          <button type="button" class="button" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      </div>
    </Show>
  );
}
