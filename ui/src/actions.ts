// One-tap actions on an ad, from a list row or the ad's page, with the notice that says where the ad went.
import { ApiError, api } from "./api";
import { MAX_KEYWORD, MAX_LIST_ITEMS, normalizeProfile, stateLabel, tabLabelOf } from "./logic";
import { act, failed, reloadForms, say } from "./state";
import type { CandidateItem, ProfileAnswer } from "./types";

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

/** Adds an ad's employer to the excluded employers rule in one tap, and skips the ad if it is still in Review. */
export async function excludeEmployer(item: CandidateItem): Promise<boolean> {
  const employer = item.employer?.trim();
  if (!employer) return false;
  const entry = employer.slice(0, MAX_KEYWORD);
  try {
    const loaded = await api<ProfileAnswer>("/api/pipeline/profile");
    const profile = normalizeProfile(loaded.profile);
    const key = entry.toLocaleLowerCase("sv-SE");
    const exists = profile.excludeEmployers.some((e) => e.trim().toLocaleLowerCase("sv-SE") === key);
    if (!exists) {
      if (profile.excludeEmployers.length >= MAX_LIST_ITEMS) {
        say(`Already excluding ${MAX_LIST_ITEMS} employers (the maximum).`, { error: true });
        return false;
      }
      const next = { ...profile, excludeEmployers: [...profile.excludeEmployers, entry] };
      await api("/api/pipeline/profile", {
        profile: next,
        baseVersion: loaded.version,
        note: `Excluded employer: ${entry}`.slice(0, 200),
      });
    }
    if (item.state === "new" || item.state === "triaging" || item.state === "shortlisted") {
      await act(item.id, "skip", { reasons: ["employer"] });
    }
    reloadForms();
    say(exists ? `“${entry}” is already in your excluded employers.` : `Excluded “${entry}” from future ads.`);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) say(error.message, { error: true });
    else failed(error);
    return false;
  }
}
