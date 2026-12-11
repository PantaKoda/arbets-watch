// One-tap actions on an ad, from a list row or the ad's page, with the notice that says where the ad went.
import { stateLabel, tabLabelOf } from "./logic";
import { act, say } from "./state";
import type { CandidateItem } from "./types";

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
