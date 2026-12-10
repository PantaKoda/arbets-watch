import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/solid/dialog";
import { Show } from "solid-js";
import type { CandidateItem } from "./types";

export function AdDialog(props: { item: CandidateItem | undefined; onClose: () => void }) {
  return (
    <Dialog
      open={props.item !== undefined}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogBackdrop class="backdrop" />
      <DialogContent class="sheet">
        <Show when={props.item}>
          {(item) => (
            <>
              <DialogTitle>{item().headline ?? "(no title)"}</DialogTitle>
              <DialogDescription>{[item().employer, item().place, item().worktime].filter(Boolean).join(" · ")}</DialogDescription>
              <Show when={item().ratingReason}>{(reason) => <p class="reason">{reason()}</p>}</Show>
            </>
          )}
        </Show>
        <DialogClose class="button">Close</DialogClose>
      </DialogContent>
    </Dialog>
  );
}
