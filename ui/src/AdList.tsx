import { Errored, For, Loading, Show, createMemo, createSignal } from "solid-js";
import { api, describe } from "./api";
import { actionLabel, actionsFor, deadlineText, ratingText, stateLabel, tabLabelOf, whenText } from "./logic";
import { act, epoch, openAd, say, tick } from "./state";
import type { CandidateItem, CandidatePage } from "./types";

const PAGE = 50;
const SERVER_PAGE = 200;

const HINTS: Record<string, string> = {
  review: "Best scores first, then the nearest deadline. A “no” from the rating is only sorted last unless you turn hiding on (More → Settings).",
  hidden: "Rated ads your hiding setting leaves out of To review. Nothing is deleted; acting on one takes it out of hiding.",
  progress: "Sent to Prepare papers: waiting for the PC, being written, or ready.",
  applied: "Ads you marked as applied. Open one to record interviews, answers and notes.",
  rejected: "Ads you skipped, and old ones a rating turned down.",
  filtered: "Dropped by your rules, with the rule responsible. “Should have been kept” moves an ad to review and notes it against the rule.",
};

/** Loads the first n ads of a tab, in pages the server allows. */
async function loadUpTo(tab: string, n: number): Promise<CandidatePage> {
  const items: CandidateItem[] = [];
  let more = true;
  while (more && items.length < n) {
    const limit = Math.min(SERVER_PAGE, n - items.length);
    const page = await api<CandidatePage>(`/api/pipeline/candidates?tab=${encodeURIComponent(tab)}&offset=${items.length}&limit=${limit}`);
    items.push(...page.items);
    more = page.more;
  }
  return { items, more };
}

export async function runAction(item: CandidateItem, action: string): Promise<void> {
  const answer = await act(item.id, action);
  const next = answer?.item;
  if (!next) return;
  if (answer.result === "unchanged") {
    say("Nothing to change.");
  } else if (action === "undo") {
    say(`Undone: back in ${tabLabelOf(next.state)}.`);
  } else if (action === "skip") {
    say("Skipped. Open the ad to add a reason, if you like.", { undoId: next.canUndo ? next.id : undefined });
  } else {
    say(`${stateLabel(next.state)}: now in ${tabLabelOf(next.state)}.`, { undoId: next.canUndo ? next.id : undefined });
  }
}

export function AdList(props: { tab: string }) {
  const [shown, setShown] = createSignal(PAGE);
  const page = createMemo(async () => {
    epoch();
    tick();
    return loadUpTo(props.tab, shown());
  });

  return (
    <div class="list-view">
      <p class="hint">{HINTS[props.tab] ?? ""}</p>
      <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
        <Loading fallback={<p class="note">Loading…</p>}>
          <Show when={page().items.length > 0} fallback={<p class="note">Nothing here.</p>}>
            <ul class="list">
              <For each={page().items}>{(item) => <AdRow item={item} />}</For>
            </ul>
            <Show when={page().more}>
              <button type="button" class="button wide" onClick={() => setShown((n) => n + PAGE)}>
                Show more
              </button>
            </Show>
          </Show>
        </Loading>
      </Errored>
    </div>
  );
}

function AdRow(props: { item: CandidateItem }) {
  const [busy, setBusy] = createSignal(false);
  const deadline = () =>
    ["new", "triaging", "shortlisted", "approved", "generating", "ready"].includes(props.item.state) ? deadlineText(props.item.deadlineUtc, Date.now()) : null;
  const quick = () => actionsFor(props.item).filter((a) => a !== "undo" && a !== "keep" && a !== "retry").slice(0, 2);
  const papers = () => {
    const i = props.item;
    if (i.docStatus === "failed") return `Papers failed${i.docNote ? `: ${i.docNote}` : ""}`;
    if (i.docStatus === "ready") return `Papers in “${i.docFolder ?? ""}”`;
    if (i.redoNote && (i.state === "approved" || i.state === "generating")) return `Sent back: ${i.redoNote}`;
    return null;
  };

  return (
    <li class="card" data-state={props.item.state}>
      <button type="button" class="row" onClick={() => openAd(props.item.id)}>
        <span class="title">{props.item.headline}</span>
        <span class="meta">{[props.item.employer, props.item.place, props.item.worktime].filter(Boolean).join(" · ")}</span>
        <span class="badges">
          <Show when={ratingText(props.item)}>
            {(text) => (
              <span class="badge" data-verdict={props.item.rating}>
                {text()}
              </span>
            )}
          </Show>
          <Show when={deadline()}>{(d) => <span class={d().urgent ? "badge urgent" : "badge"}>{d().text}</span>}</Show>
          <Show when={props.item.unpublished}>
            <span class="badge">No longer published</span>
          </Show>
          <Show when={props.item.state !== "new" && props.item.state !== "shortlisted"}>
            <span class="badge plain">{stateLabel(props.item.state)}</span>
          </Show>
          <span class="when">{whenText(props.item.publishedUtc, Date.now())}</span>
        </span>
        <Show when={props.item.ratingReason ?? props.item.decisionReason}>{(text) => <span class="reason">{text()}</span>}</Show>
        <Show when={papers()}>{(text) => <span class="reason">{text()}</span>}</Show>
      </button>
      <Show when={quick().length > 0}>
        <div class="row-actions">
          <For each={quick()}>
            {(action, index) => (
              <button
                type="button"
                class={index() === 0 ? "button small primary" : "button small"}
                disabled={busy()}
                onClick={async () => {
                  setBusy(true);
                  await runAction(props.item, action);
                  setBusy(false);
                }}
              >
                {actionLabel(action)}
              </button>
            )}
          </For>
        </div>
      </Show>
    </li>
  );
}
