import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/solid/dialog";
import { Errored, For, Loading, Show, createMemo } from "solid-js";
import { AdSheet } from "./AdSheet";
import { NoticeBar } from "./Notice";
import { api, describe } from "./api";
import { ageText, dateText, ratingText, todayIso } from "./logic";
import { act, epoch, failed, openAd, reload, say, setSheet, sheet } from "./state";
import type { Check, FollowUps } from "./types";

/** The one bottom sheet: an ad, the weekly check, or the "no reply" suggestions. */
export function Sheets() {
  return (
    <Dialog
      open={sheet() !== undefined}
      onOpenChange={(open) => {
        if (!open) setSheet(undefined);
      }}
    >
      <DialogBackdrop class="backdrop" />
      <DialogContent class="sheet">
        <DialogClose class="sheet-close" aria-label="Close">
          ×
        </DialogClose>
        <Show when={sheet()} keyed>
          {(s) => (s.kind === "ad" ? <AdSheet id={s.id} fromCheck={s.fromCheck} /> : s.kind === "check" ? <CheckSheet /> : <FollowUpsSheet />)}
        </Show>
        <NoticeBar />
      </DialogContent>
    </Dialog>
  );
}

function CheckSheet() {
  const check = createMemo(async () => {
    epoch();
    return api<Check>("/api/pipeline/check");
  });

  const label = async (id: string, value: "hide_ok" | "should_show") => {
    if (await act(id, "check", { label: value })) say(value === "hide_ok" ? "Noted: right to hide." : "Noted: back in To review.");
  };

  return (
    <>
      <DialogTitle>Weekly check</DialogTitle>
      <DialogDescription>
        A few hidden ads, the same all week. Say whether hiding them was right: the answers go into the data set and tune the rating.
      </DialogDescription>
      <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
        <Loading fallback={<p class="note">Loading…</p>}>
          <p class="muted small">
            {check().hidden} hidden now · last check {ageText(check().lastCheckUtc, Date.now())}
          </p>
          <Show when={check().items.length > 0} fallback={<p class="note">All labelled for this week.</p>}>
            <ul class="list">
              <For each={check().items}>
                {(item) => (
                  <li class="card">
                    <button type="button" class="row" onClick={() => openAd(item.id, true)}>
                      <span class="title">{item.headline}</span>
                      <span class="meta">{[item.employer, item.place].filter(Boolean).join(" · ")}</span>
                      <Show when={ratingText(item)}>{(text) => <span class="badge">{text()}</span>}</Show>
                      <Show when={item.ratingReason}>{(text) => <span class="reason">{text()}</span>}</Show>
                    </button>
                    <div class="row-actions">
                      <button type="button" class="button small" onClick={() => label(item.id, "hide_ok")}>
                        Right to hide
                      </button>
                      <button type="button" class="button small" onClick={() => label(item.id, "should_show")}>
                        Should have shown
                      </button>
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Loading>
      </Errored>
    </>
  );
}

function FollowUpsSheet() {
  const followUps = createMemo(async () => {
    epoch();
    return api<FollowUps>("/api/pipeline/followups");
  });

  const noReply = async (id: string) => {
    try {
      await api(`/api/pipeline/candidates/${encodeURIComponent(id)}/events`, { kind: "no_reply", date: todayIso(Date.now()) });
      say("“No reply” recorded.");
      reload();
    } catch (error) {
      failed(error);
    }
  };

  return (
    <>
      <DialogTitle>No answer yet</DialogTitle>
      <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
        <Loading fallback={<p class="note">Loading…</p>}>
          <DialogDescription>
            Applied {followUps().weeks} weeks ago or more, with no answer recorded. Nothing is recorded by itself: confirm “no reply” where it is still
            true, or open the ad to record what did happen.
          </DialogDescription>
          <Show when={followUps().items.length > 0} fallback={<p class="note">Nothing to follow up.</p>}>
            <ul class="list">
              <For each={followUps().items}>
                {(f) => (
                  <li class="card">
                    <button type="button" class="row" onClick={() => openAd(f.id)}>
                      <span class="title">{f.headline}</span>
                      <span class="meta">{[f.employer, `applied ${dateText(f.applied)}`].filter(Boolean).join(" · ")}</span>
                    </button>
                    <div class="row-actions">
                      <button type="button" class="button small primary" onClick={() => noReply(f.id)}>
                        No reply
                      </button>
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Loading>
      </Errored>
    </>
  );
}
