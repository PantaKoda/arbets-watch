// The filter rules being edited. Each Filters page edits one part of one shared draft; nothing reaches the server
// until the draft is previewed and saved on the Preview page. The draft lasts for this browser tab (sessionStorage), so
// moving between pages or reloading keeps it; it is dropped when the saved rules change underneath it.
import { createContext, createSignal, useContext } from "solid-js";
import { normalizeProfile, profileKey } from "./logic";
import type { PlaceRegion, Preview, Profile, ProfileAnswer } from "./types";

const DRAFT_KEY = "arbetswatch.rulesDraft";

interface StoredDraft {
  base: number;
  profile: Profile;
}

function session(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

function readDraft(): StoredDraft | undefined {
  try {
    const raw: unknown = JSON.parse(session()?.getItem(DRAFT_KEY) ?? "null");
    if (raw === null || typeof raw !== "object") return undefined;
    const d = raw as Record<string, unknown>;
    return typeof d.base === "number" ? { base: d.base, profile: normalizeProfile(d.profile) } : undefined;
  } catch {
    return undefined;
  }
}

// The draft as last written, read at once by edits (two edits in one moment must both count); the signal tells the
// pages, and its writes settle a moment later.
let latest = readDraft();
const [draft, setDraftSignal] = createSignal<StoredDraft | undefined>(latest);

function storeDraft(next: StoredDraft | undefined): void {
  latest = next;
  setDraftSignal(next);
  if (next) session()?.setItem(DRAFT_KEY, JSON.stringify(next));
  else session()?.removeItem(DRAFT_KEY);
}

/** The last preview: the exact draft it was run on (as profileKey), and its answer. */
export const [preview, setPreview] = createSignal<{ key: string; result: Preview } | undefined>();
export const [previewDays, setPreviewDays] = createSignal(30);
/** Templates ticked on the Templates page, waiting to be added (kept while moving between pages); while there are some, that page shows its own bar. */
export const [templatesChosen, setTemplatesChosen] = createSignal<ReadonlySet<string>>(new Set<string>());

export interface RulesLoaded {
  answer: ProfileAnswer;
  regions: PlaceRegion[];
}

/** Given to the Filters pages by their layout, which loads the saved rules once for all of them. */
export const RulesContext = createContext<() => RulesLoaded>();

export interface Rules {
  loaded: () => RulesLoaded;
  version: () => number;
  saved: () => Profile;
  current: () => Profile;
  dirty: () => boolean;
  edit: (update: (p: Profile) => Profile) => void;
  replace: (p: Profile) => void;
  discard: () => void;
}

export function useRules(): Rules {
  const loaded = useContext(RulesContext);
  const version = () => loaded().answer.version;
  const saved = () => normalizeProfile(loaded().answer.profile);
  // A draft made on another version of the rules is no longer about these.
  const own = () => {
    const d = draft();
    return d && d.base === version() ? d : undefined;
  };
  const current = () => own()?.profile ?? saved();
  const dirty = () => {
    const d = own();
    return d !== undefined && profileKey(d.profile) !== profileKey(saved());
  };
  const replace = (p: Profile) => {
    if (profileKey(p) === profileKey(saved())) storeDraft(undefined);
    else storeDraft({ base: version(), profile: p });
  };
  return {
    loaded,
    version,
    saved,
    current,
    dirty,
    edit: (update) => replace(update(latest && latest.base === version() ? latest.profile : saved())),
    replace,
    discard: () => {
      storeDraft(undefined);
      setPreview(undefined);
    },
  };
}

/** After a save: the new version becomes the saved rules, and the draft and its preview are done. */
export function draftSaved(): void {
  storeDraft(undefined);
  setPreview(undefined);
}
