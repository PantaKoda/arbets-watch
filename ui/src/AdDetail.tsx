// One ad: what it is, what you can do with it, its papers, history, decisions and ratings, and the ad's own text.
// Everything here came from the ad or from a worker: text only.
import { Errored, For, Loading, Show, createMemo, createSignal, onSettled } from "solid-js";
import { excludeEmployer, runAction } from "./actions";
import { api } from "./api";
import { adLanguage, englishFor, setAdLanguage, shownTitle, translating, translatingText } from "./english";
import { History } from "./History";
import { Icon } from "./Icon";
import {
  MAX_REDO_NOTE, MAX_SKIP_NOTE, SKIP_REASONS, actionLabel, actionsFor, adLink, aria, decisionLabel, deadlineText, hideSettingText, mailLink, ratingLabel,
  ratingText, reasonLabel, stateLabel, toggleReason, webLink, whenText,
} from "./logic";
import { Facts, Load } from "./Page";
import { useStatus } from "./Shell";
import { act, epoch, now, say } from "./state";
import type { CandidateDetail, DecisionRecord, SearchMatch, TextAnswer } from "./types";

/** How often an open ad whose text is still being fetched looks again. */
const TEXT_POLL_MS = 5_000;

/** Ads already moved to the front of the queue in this visit: asking once is enough. */
const hurried = new Set<string>();

export function AdDetail(props: { id: string; fromCheck?: boolean; back: { href: string; label: string } }) {
  const [again, setAgain] = createSignal(0);
  const detail = createMemo(async () => {
    epoch();
    again();
    return api<CandidateDetail>(`/api/pipeline/candidates/${encodeURIComponent(props.id)}`);
  });

  // While its text is on its way, the ad asks to be read next and looks again every few seconds.
  onSettled(() => {
    const timer = setInterval(() => {
      let waiting = false;
      try {
        waiting = detail().detailsStatus === "pending";
      } catch {
        waiting = false;
      }

      if (!waiting || document.visibilityState !== "visible") return;
      if (!hurried.has(props.id)) {
        hurried.add(props.id);
        void api(`/api/pipeline/candidates/${encodeURIComponent(props.id)}/fetch`, {}).catch(() => hurried.delete(props.id));
      }

      setAgain((a) => a + 1);
    }, TEXT_POLL_MS);
    return () => clearInterval(timer);
  });

  return (
    <article class="ad-detail" aria-labelledby="ad-title">
      <div class="detail-bar">
        <a class="back-link" href={props.back.href}>
          <Icon name="arrowLeft" size={16} />
          {props.back.label}
        </a>
        <a class="icon-button detail-close" href={props.back.href} aria-label={`Close, back to ${props.back.label}`}>
          <Icon name="close" />
        </a>
      </div>
      <Load rows={6} label="Loading the ad…">
        <AdBody d={detail()} fromCheck={props.fromCheck ?? false} />
      </Load>
    </article>
  );
}

function AdBody(props: { d: CandidateDetail; fromCheck: boolean }) {
  const item = () => props.d.item;
  const [busy, setBusy] = createSignal(false);
  const lastSkip = () => [...props.d.decisions].reverse().find((d) => d.action === "skip");
  const meta = () => [item().employer, item().place, item().worktime].filter(Boolean).join(" · ");
  const status = useStatus();
  const title = () => shownTitle(item(), adLanguage());

  const run = async (action: string) => {
    setBusy(true);
    await runAction(item(), action);
    setBusy(false);
  };

  const blockEmployer = async () => {
    setBusy(true);
    await excludeEmployer(item());
    setBusy(false);
  };

  return (
    <>
      <header class="ad-head">
        <h1 id="ad-title" class="ad-head-title" lang={title().lang}>
          {title().text}
        </h1>
        <Show when={title().original}>{(original) => <p class="ad-head-original muted small" lang="sv">{original()}</p>}</Show>
        <Show when={meta()}>
          <p class="ad-head-meta">{meta()}</p>
        </Show>
        <p class="badges">
          <span class="badge plain">{stateLabel(item().state)}</span>
          <Show when={ratingText(item())}>
            {(text) => (
              <span class="badge" data-verdict={item().rating}>
                {text()}
              </span>
            )}
          </Show>
          <Show when={deadlineText(item().deadlineUtc, now())}>{(d) => <span class={d().urgent ? "badge urgent" : "badge"}>{d().text}</span>}</Show>
          <Show when={item().unpublished}>
            <span class="badge">No longer published</span>
          </Show>
        </p>
        <Show when={translating(status().translation)}>
          <LanguageSwitch />
        </Show>
        <div class="actions">
          <For each={actionsFor(item())}>
            {(action, index) => (
              <button type="button" class={index() === 0 && action !== "undo" ? "button primary" : "button"} disabled={busy()} onClick={() => run(action)}>
                <Show when={action === "undo"}>
                  <Icon name="undo" size={16} />
                </Show>
                {actionLabel(action)}
              </button>
            )}
          </For>
          <Show when={item().employer && item().state !== "applied"}>
            <button type="button" class="button quiet" disabled={busy()} onClick={blockEmployer}>
              Exclude employer
            </button>
          </Show>
          <Show when={adLink(item().url)}>
            {(href) => (
              <a class="button quiet" href={href()} target="_blank" rel="noopener noreferrer">
                Platsbanken
                <Icon name="external" size={16} />
              </a>
            )}
          </Show>
        </div>
      </header>

      <Show when={props.fromCheck && item().state === "shortlisted"}>
        <CheckLabels id={item().id} label={item().checkLabel} />
      </Show>
      <Show when={item().state === "skipped" && lastSkip()}>{(skip) => <SkipReasons id={item().id} skip={skip()} />}</Show>
      <Show when={item().state === "ready"}>
        <Redo id={item().id} />
      </Show>
      <Papers d={props.d} />
      <HowToApplySection d={props.d} />

      <section class="detail-section">
        <h2>Why it is here</h2>
        <p>
          {item().decisionReason ?? (props.d.origin === "manual" ? "You chose to prepare papers for it from the full list." : "Not decided by the filters yet.")}
        </p>
        <Show when={item().corrected}>
          <p class="muted small">You kept this although the rule “{item().decisionRuleName ?? ""}” dropped it.</p>
        </Show>
        <Show when={(item().matchedSearches ?? []).length > 0}>
          <p class="badges" aria-label="Kept by your searches">
            <SearchBadges matched={item().matchedSearches} />
          </p>
        </Show>
        <Show when={item().rating}>
          <p>
            <strong>{ratingLabel(item().rating)}:</strong> {item().ratingReason ?? ""}
          </p>
          <Show when={item().ratingGaps.length > 0}>
            <p class="muted small">Gaps: {item().ratingGaps.join("; ")}</p>
          </Show>
        </Show>
      </section>

      <AboutTheJob d={props.d} english={translatingText(status().translation) && adLanguage() === "en"} />
      <History id={item().id} state={item().state} events={props.d.events} />
      <Decisions decisions={props.d.decisions} />
      <Ratings d={props.d} />
      <JobFacts d={props.d} />
    </>
  );
}

function Papers(props: { d: CandidateDetail }) {
  const i = () => props.d.item;
  // A redo note matters while new papers are on their way; afterwards it is in the decision log.
  const redo = () => (i().state === "approved" || i().state === "generating" ? i().redoNote : undefined);
  return (
    <Show when={i().docStatus || redo()}>
      <section class="detail-section">
        <h2>Papers</h2>
        <Show when={i().docStatus === "ready"}>
          <p class="ok-text">
            Ready in the folder “{i().docFolder ?? ""}”{i().docNote ? ` (${i().docNote})` : ""}.
          </p>
        </Show>
        <Show when={i().docStatus === "failed"}>
          <p class="danger-text">Failed{i().docNote ? `: ${i().docNote}` : "."}</p>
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
    <section class="detail-section tinted">
      <h2>Weekly check</h2>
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
    <section class="detail-section tinted">
      <h2>Why skip? (optional)</h2>
      <div class="chips" role="group" aria-label="Reasons">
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
              <Show when={reasons().includes(r.id)}>
                <Icon name="check" size={14} />
              </Show>
              {r.label}
            </button>
          )}
        </For>
      </div>
      <label class="field">
        <span class="field-label">Note{reasons().includes("other") ? " (needed for “Other”)" : ""}</span>
        <textarea rows="2" maxlength={MAX_SKIP_NOTE} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
      </label>
      <div class="actions">
        <button type="button" class="button" onClick={() => save(reasons(), note())}>
          Save note
        </button>
      </div>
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
    <section class="detail-section tinted">
      <h2>Redo the papers</h2>
      <label class="field">
        <span class="field-label">What should change?</span>
        <textarea rows="2" maxlength={MAX_REDO_NOTE} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
      </label>
      <div class="actions">
        <button type="button" class="button" onClick={send}>
          Send back with this note
        </button>
      </div>
    </section>
  );
}

function HowToApplySection(props: { d: CandidateDetail }) {
  const how = () => props.d.howToApply;
  const subject = () => how()?.reference ?? props.d.item.headline;
  return (
    <Show when={how()}>
      {(h) => (
        <section class="detail-section">
          <h2>How to apply</h2>
          <Show when={h().viaPlatsbanken}>
            <p>Apply through Platsbanken.</p>
          </Show>
          <Show when={webLink(h().url)}>
            {(href) => (
              <p>
                <a class="break" href={href()} target="_blank" rel="noopener noreferrer">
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
      <section class="detail-section">
        <h2>Your decisions</h2>
        <ul class="timeline">
          <For each={[...props.decisions].reverse()}>
            {(d) => (
              <li>
                <span class="timeline-when">{whenText(d.decidedUtc, now())}</span>
                <span>
                  <strong>{decisionLabel(d.action)}</strong>
                  <Show when={d.reasons.length > 0}>: {d.reasons.map(reasonLabel).join(", ")}</Show>
                  <Show when={d.note}>{(note) => <> — “{note()}”</>}</Show>
                  <span class="muted"> ({hideSettingText(d.hideSetting)})</span>
                </span>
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
      <section class="detail-section">
        <h2>Ratings</h2>
        <ul class="timeline">
          <For each={[...props.d.ratings].reverse()}>
            {(r) => (
              <li>
                <span class="timeline-when">{whenText(r.ratedUtc, now())}</span>
                <span>
                  <strong>
                    {ratingLabel(r.verdict) ?? r.verdict} · {r.score}
                  </strong>{" "}
                  <span class="muted">
                    {r.model}, preferences v{r.preferenceVersion}
                  </span>
                  <span class="block">{r.reason}</span>
                  <Show when={r.gaps.length > 0}>
                    <span class="block muted">Gaps: {r.gaps.join("; ")}</span>
                  </Show>
                </span>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}

/** The ad's own text and its listed qualifications, near the top: it is what a person reads to decide. */
/** English or the original Swedish, for this ad's title and text and the lists; kept on this device. */
function LanguageSwitch() {
  return (
    <div class="lang-switch" role="group" aria-label="Language of the ad">
      <button type="button" class="lang-option" aria-pressed={aria(adLanguage() === "en")} onClick={() => setAdLanguage("en")}>
        English
      </button>
      <button type="button" class="lang-option" aria-pressed={aria(adLanguage() === "sv")} onClick={() => setAdLanguage("sv")}>
        Swedish (original)
      </button>
    </div>
  );
}

function AboutTheJob(props: { d: CandidateDetail; english: boolean }) {
  return (
    <>
      <section class="detail-section">
        <h2>About the job</h2>
        <Show when={props.d.description} fallback={<NoText d={props.d} />}>
          {(text) => (
            <Show when={props.english} fallback={<p class="pre prose" lang="sv">{text()}</p>}>
              {/* Never in the way of reading: the Swedish shows until the English is here, and stays if it can't come. */}
              <Errored fallback={() => <Original text={text()} note="The translation could not be loaded: showing the original Swedish." />}>
                <Loading
                  fallback={
                    <Original text={text()} note="Translating to English…" busy />
                  }
                >
                  <EnglishText id={props.d.item.id} text={text()} />
                </Loading>
              </Errored>
            </Show>
          )}
        </Show>
      </section>
      <Show when={props.d.requirements.length > 0}>
        <section class="detail-section">
          <h2>Qualifications</h2>
          <ul class="plain-list">
            <For each={props.d.requirements}>
              {(r) => (
                <li class="requirement">
                  <span class="muted small">{r.category}</span>
                  <span>
                    {r.label} <span class={r.required ? "badge urgent" : "badge plain"}>{r.required ? "Required" : "Merit"}</span>
                  </span>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>
    </>
  );
}

/** The ad's own text, with a short note on why it isn't in English. */
function Original(props: { text: string; note?: string; busy?: boolean }) {
  return (
    <>
      <Show when={props.note}>
        <p class={props.busy ? "muted small translation-note fetching" : "muted small translation-note"} role="status">
          <Show when={props.busy}>
            <Icon name="refresh" size={14} class="spin" />
          </Show>
          {props.note}
        </p>
      </Show>
      <p class="pre prose" lang="sv">
        {props.text}
      </p>
    </>
  );
}

const TEXT_NOTES: Partial<Record<TextAnswer["status"], string>> = {
  quota: "DeepL's characters for this month are used up: showing the original Swedish.",
  failed: "The translation failed: showing the original Swedish. Open the ad again to try again.",
  english: "This ad is written in English.",
};

/** The description in English by DeepL, as text only; the original Swedish when it can't be had. */
function EnglishText(props: { id: string; text: string }) {
  const answer = createMemo(() => englishFor(props.id, props.text));
  return (
    <Show when={answer().status === "translated" && answer().text} fallback={<Original text={props.text} note={TEXT_NOTES[answer().status]} />}>
      {(english) => (
        <>
          <p class="pre prose" lang="en">
            {english()}
          </p>
          <p class="muted small translation-note">Translated by DeepL. Choose “Swedish (original)” above for the ad as published.</p>
        </>
      )}
    </Show>
  );
}

/** Why there is no text: still being fetched (it fills in by itself), never available, or removed by retention. */
function NoText(props: { d: CandidateDetail }) {
  const link = () => adLink(props.d.item.url);
  const onPlatsbanken = () => (
    <Show when={link()}>
      {(href) => (
        <>
          {" "}
          <a href={href()} target="_blank" rel="noopener noreferrer">
            Read it on Platsbanken
          </a>
          .
        </>
      )}
    </Show>
  );
  return (
    <Show
      when={props.d.detailsStatus === "pending"}
      fallback={
        <p class="muted">
          {props.d.textDropped
            ? "The text was removed by retention."
            : props.d.detailsStatus === "missing"
              ? "JobSearch doesn't have this ad's text."
              : "No text stored for this ad."}
          {onPlatsbanken()}
        </p>
      }
    >
      <p class="muted fetching" role="status">
        <Icon name="refresh" size={14} class="spin" />
        Fetching the ad text… It appears here by itself in a moment.{onPlatsbanken()}
      </p>
    </Show>
  );
}

function JobFacts(props: { d: CandidateDetail }) {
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
        ["Published", whenText(d.item.publishedUtc, now())],
        ["Apply by", whenText(d.item.deadlineUtc, now())],
        ["Details", d.detailsStatus === "missing" ? "Could not be fetched from JobSearch" : d.detailsStatus === "pending" ? "Being fetched" : undefined],
        ["Ad ID", d.item.id],
      ] as [string, string | undefined][]
    ).filter((row): row is [string, string] => Boolean(row[1]));
  });

  return (
    <section class="detail-section">
      <h2>The job</h2>
      <Facts rows={rows()} />
    </section>
  );
}

/** The searches an ad was kept by, as labels. */
export function SearchBadges(props: { matched: SearchMatch[] | undefined }) {
  return (
    <For each={props.matched ?? []}>
      {(s) => (
        <span class="badge accent search-badge" title={`Kept by your search “${s.name}”`}>
          <Icon name="search" size={12} />
          <span class="search-badge-name">{s.name}</span>
        </span>
      )}
    </For>
  );
}
