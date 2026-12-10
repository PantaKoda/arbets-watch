import { DialogDescription, DialogTitle } from "@ui-sdk/solid/dialog";
import { Errored, For, Loading, Show, createMemo, createSignal } from "solid-js";
import { runAction } from "./AdList";
import { api, describe } from "./api";
import { History } from "./History";
import {
  MAX_REDO_NOTE, MAX_SKIP_NOTE, SKIP_REASONS, actionLabel, actionsFor, adLink, decisionLabel, deadlineText, hideSettingText, mailLink, ratingLabel,
  ratingText, reasonLabel, stateLabel, toggleReason, webLink, whenText,
  aria,
} from "./logic";
import { act, epoch, say } from "./state";
import type { CandidateDetail, DecisionRecord } from "./types";

export function AdSheet(props: { id: string; fromCheck?: boolean }) {
  const detail = createMemo(async () => {
    epoch();
    return api<CandidateDetail>(`/api/pipeline/candidates/${encodeURIComponent(props.id)}`);
  });

  return (
    <Errored
      fallback={(error) => (
        <>
          <DialogTitle>Ad {props.id}</DialogTitle>
          <p class="note error">{describe(error())}</p>
        </>
      )}
    >
      <Loading fallback={<DialogTitle>Loading…</DialogTitle>}>
        <AdBody d={detail()} fromCheck={props.fromCheck ?? false} />
      </Loading>
    </Errored>
  );
}

function AdBody(props: { d: CandidateDetail; fromCheck: boolean }) {
  const item = () => props.d.item;
  const [busy, setBusy] = createSignal(false);
  const lastSkip = () => [...props.d.decisions].reverse().find((d) => d.action === "skip");

  const run = async (action: string) => {
    setBusy(true);
    await runAction(item(), action);
    setBusy(false);
  };

  return (
    <div class="ad">
      <DialogTitle>{item().headline}</DialogTitle>
      <DialogDescription>{[item().employer, item().place, item().worktime].filter(Boolean).join(" · ")}</DialogDescription>
      <p class="badges">
        <span class="badge plain">{stateLabel(item().state)}</span>
        <Show when={ratingText(item())}>
          {(text) => (
            <span class="badge" data-verdict={item().rating}>
              {text()}
            </span>
          )}
        </Show>
        <Show when={deadlineText(item().deadlineUtc, Date.now())}>{(d) => <span class={d().urgent ? "badge urgent" : "badge"}>{d().text}</span>}</Show>
        <Show when={item().unpublished}>
          <span class="badge">No longer published</span>
        </Show>
      </p>

      <div class="actions">
        <For each={actionsFor(item())}>
          {(action, index) => (
            <button type="button" class={index() === 0 && action !== "undo" ? "button primary" : "button"} disabled={busy()} onClick={() => run(action)}>
              {actionLabel(action)}
            </button>
          )}
        </For>
        <Show when={adLink(item().url)}>
          {(href) => (
            <a class="button" href={href()} target="_blank" rel="noopener noreferrer">
              Platsbanken
            </a>
          )}
        </Show>
      </div>

      <Show when={props.fromCheck && item().state === "shortlisted"}>
        <CheckLabels id={item().id} label={item().checkLabel} />
      </Show>
      <Show when={item().state === "skipped" && lastSkip()}>{(skip) => <SkipReasons id={item().id} skip={skip()} />}</Show>
      <Show when={item().state === "ready"}>
        <Redo id={item().id} />
      </Show>
      <Papers d={props.d} />
      <HowToApplySection d={props.d} />

      <section>
        <h3>Why it is here</h3>
        <p>
          {item().decisionReason ??
            (props.d.origin === "manual" ? "You chose to prepare papers for it from the full list." : "Not decided by the rules yet.")}
        </p>
        <Show when={item().corrected}>
          <p class="muted small">You kept this although rule “{item().decisionRuleName ?? ""}” dropped it.</p>
        </Show>
        <Show when={item().rating}>
          <p>
            {ratingLabel(item().rating)}: {item().ratingReason ?? ""}
          </p>
          <Show when={item().ratingGaps.length > 0}>
            <p class="muted small">Gaps: {item().ratingGaps.join("; ")}</p>
          </Show>
        </Show>
      </section>

      <History id={item().id} state={item().state} events={props.d.events} />
      <Decisions decisions={props.d.decisions} />
      <Ratings d={props.d} />
      <Job d={props.d} />
    </div>
  );
}

function Papers(props: { d: CandidateDetail }) {
  const i = () => props.d.item;
  // A redo note matters while new papers are on their way; afterwards it is in the decision log.
  const redo = () => (i().state === "approved" || i().state === "generating" ? i().redoNote : undefined);
  return (
    <Show when={i().docStatus || redo()}>
      <section>
        <h3>Papers</h3>
        <Show when={i().docStatus === "ready"}>
          <p>
            Ready in the folder “{i().docFolder ?? ""}”{i().docNote ? ` (${i().docNote})` : ""}.
          </p>
        </Show>
        <Show when={i().docStatus === "failed"}>
          <p class="warn-text">Failed{i().docNote ? `: ${i().docNote}` : "."}</p>
        </Show>
        <Show when={redo()}>{(note) => <p>Sent back with: “{note()}”</p>}</Show>
      </section>
    </Show>
  );
}

function CheckLabels(props: { id: string; label: string | undefined }) {
  const label = async (value: "hide_ok" | "should_show") => {
    if (await act(props.id, "check", { label: value })) {
      say(value === "hide_ok" ? "Noted: right to hide." : "Noted: it comes back to To review.");
    }
  };
  return (
    <section class="callout">
      <h3>Weekly check</h3>
      <p class="small">Hiding left this ad out of To review. Was that right?</p>
      <div class="actions">
        <button type="button" class="button" aria-pressed={aria(props.label === "hide_ok")} onClick={() => label("hide_ok")}>
          Right to hide
        </button>
        <button type="button" class="button" aria-pressed={aria(props.label === "should_show")} onClick={() => label("should_show")}>
          Should have shown
        </button>
      </div>
    </section>
  );
}

/** Optional reasons for a skip: each tap saves; "Other" needs a note first. */
function SkipReasons(props: { id: string; skip: DecisionRecord }) {
  const [reasons, setReasons] = createSignal(() => props.skip.reasons);
  const [note, setNote] = createSignal(() => props.skip.note ?? "");

  const save = async (next: string[], text: string) => {
    if (next.includes("other") && text.trim() === "") {
      say("Write a few words for “Other”, then save.");
      return;
    }
    if (await act(props.id, "reasons", { reasons: next, note: text.trim() === "" ? undefined : text })) say("Reason saved.");
  };

  return (
    <section class="callout">
      <h3>Why skip? (optional)</h3>
      <div class="chips">
        <For each={SKIP_REASONS}>
          {(r) => (
            <button
              type="button"
              class="chip"
              aria-pressed={aria(reasons().includes(r.id))}
              onClick={() => {
                const next = toggleReason(reasons(), r.id);
                const text = note();
                setReasons(next);
                if (!next.includes("other") || text.trim() !== "") void save(next, text);
              }}
            >
              {r.label}
            </button>
          )}
        </For>
      </div>
      <label class="field">
        <span>Note{reasons().includes("other") ? " (needed for “Other”)" : ""}</span>
        <textarea rows="2" maxlength={MAX_SKIP_NOTE} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
      </label>
      <button type="button" class="button" onClick={() => save(reasons(), note())}>
        Save note
      </button>
    </section>
  );
}

function Redo(props: { id: string }) {
  const [note, setNote] = createSignal("");
  const send = async () => {
    const text = note().trim();
    if (text === "") {
      say("Say what should change.");
      return;
    }
    if (await act(props.id, "redo", { note: text })) say("Sent back. The PC writes new papers with your note.");
  };
  return (
    <section class="callout">
      <h3>Redo the papers</h3>
      <label class="field">
        <span>What should change?</span>
        <textarea rows="2" maxlength={MAX_REDO_NOTE} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
      </label>
      <button type="button" class="button" onClick={send}>
        Send back with this note
      </button>
    </section>
  );
}

function HowToApplySection(props: { d: CandidateDetail }) {
  const how = () => props.d.howToApply;
  const subject = () => how()?.reference ?? props.d.item.headline;
  return (
    <Show when={how()}>
      {(h) => (
        <section>
          <h3>How to apply</h3>
          <Show when={h().viaPlatsbanken}>
            <p>Apply through Platsbanken.</p>
          </Show>
          <Show when={webLink(h().url)}>
            {(href) => (
              <p>
                <a href={href()} target="_blank" rel="noopener noreferrer">
                  {href()}
                </a>
              </p>
            )}
          </Show>
          <Show when={mailLink(h().email, subject())}>
            {(href) => (
              <p>
                <a href={href()}>{h().email}</a>
              </p>
            )}
          </Show>
          <Show when={h().reference}>{(text) => <p>Reference: {text()}</p>}</Show>
          <Show when={h().information}>{(text) => <p class="pre">{text()}</p>}</Show>
          <Show when={h().other}>{(text) => <p class="pre">{text()}</p>}</Show>
        </section>
      )}
    </Show>
  );
}

function Decisions(props: { decisions: DecisionRecord[] }) {
  return (
    <Show when={props.decisions.length > 0}>
      <section>
        <h3>Your decisions</h3>
        <ul class="plain-list small">
          <For each={[...props.decisions].reverse()}>
            {(d) => (
              <li>
                <span class="muted">{whenText(d.decidedUtc, Date.now())}</span> {decisionLabel(d.action)}
                <Show when={d.reasons.length > 0}>: {d.reasons.map(reasonLabel).join(", ")}</Show>
                <Show when={d.note}>{(note) => <> — “{note()}”</>}</Show>
                <span class="muted"> ({hideSettingText(d.hideSetting)})</span>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}

function Ratings(props: { d: CandidateDetail }) {
  return (
    <Show when={props.d.ratings.length > 0}>
      <section>
        <h3>Ratings</h3>
        <ul class="plain-list small">
          <For each={[...props.d.ratings].reverse()}>
            {(r) => (
              <li>
                <strong>
                  {ratingLabel(r.verdict) ?? r.verdict} · {r.score}
                </strong>{" "}
                <span class="muted">
                  {r.model}, preferences v{r.preferenceVersion}, {whenText(r.ratedUtc, Date.now())}
                </span>
                <div>{r.reason}</div>
                <Show when={r.gaps.length > 0}>
                  <div class="muted">Gaps: {r.gaps.join("; ")}</div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}

function Job(props: { d: CandidateDetail }) {
  const yesNo = (value: boolean | undefined) => (value === true ? "Required" : value === false ? "Not required" : undefined);
  const rows = createMemo(() => {
    const d = props.d;
    return (
      [
        ["Occupation", d.occupation?.label],
        ["Group", d.occupationGroup?.label],
        ["Field", d.occupationField?.label],
        ["Employment", [d.employmentType?.label, d.duration?.label].filter(Boolean).join(", ")],
        ["Hours", d.item.worktime],
        ["Org. number", d.orgNumber],
        ["Driving licence", yesNo(d.drivingLicenceRequired)],
        ["Experience", yesNo(d.experienceRequired)],
        ["Published", whenText(d.item.publishedUtc, Date.now())],
        ["Apply by", whenText(d.item.deadlineUtc, Date.now())],
        ["Details", d.detailsStatus === "missing" ? "Could not be fetched from JobSearch" : d.detailsStatus === "pending" ? "Being fetched" : undefined],
        ["Ad ID", d.item.id],
      ] as [string, string | undefined][]
    ).filter((row): row is [string, string] => Boolean(row[1]));
  });

  return (
    <>
      <section>
        <h3>The job</h3>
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
      </section>
      <Show when={props.d.requirements.length > 0}>
        <section>
          <h3>Qualifications</h3>
          <dl class="facts">
            <For each={props.d.requirements}>
              {(r) => (
                <>
                  <dt>{r.category}</dt>
                  <dd>
                    {r.label} <span class={r.required ? "tag required" : "tag"}>{r.required ? "Required" : "Merit"}</span>
                  </dd>
                </>
              )}
            </For>
          </dl>
        </section>
      </Show>
      <section>
        <h3>About the job</h3>
        <Show
          when={props.d.description}
          fallback={<p class="muted">{props.d.textDropped ? "The text was removed by retention; open the ad on Platsbanken." : "No text stored."}</p>}
        >
          {(text) => <p class="pre">{text()}</p>}
        </Show>
      </section>
    </>
  );
}
