// App-wide state: when to reload, what the sheet shows, and the notice at the bottom. Plain signals; no stores.
import { createSignal } from "solid-js";
import { ApiError, api } from "./api";
import type { ActionAnswer } from "./types";

/** Every view that shows server data reads this, so one bump reloads what is on screen after a change. */
export const [epoch, setEpoch] = createSignal(0);

export function reload(): void {
  setEpoch((e) => e + 1);
}

/** Bumped by the periodic poll: status and lists read it, forms never do, so a poll can't reset what is being typed. */
export const [tick, setTick] = createSignal(0);

export function poll(): void {
  setTick((t) => t + 1);
}

export type Sheet = { kind: "ad"; id: string; fromCheck?: boolean } | { kind: "check" } | { kind: "followups" };

export const [sheet, setSheet] = createSignal<Sheet | undefined>();

export function openAd(id: string, fromCheck = false): void {
  setSheet({ kind: "ad", id, fromCheck });
}

export interface Notice {
  text: string;
  error?: boolean;
  /** An ad whose last action can be undone from the notice. */
  undoId?: string;
}

export const [notice, setNotice] = createSignal<Notice | undefined>();

let noticeTimer: ReturnType<typeof setTimeout> | undefined;

export function say(text: string, more: Omit<Notice, "text"> = {}): void {
  clearTimeout(noticeTimer);
  setNotice({ text, ...more });
  noticeTimer = setTimeout(() => setNotice(undefined), more.undoId ? 10000 : 6000);
}

export function failed(error: unknown): void {
  say(error instanceof ApiError || error instanceof Error ? error.message : "Something went wrong.", { error: true });
}

/** Runs one action on an ad and reloads; the caller words the notice. Errors are shown and give undefined. */
export async function act(id: string, action: string, extra: Record<string, unknown> = {}): Promise<ActionAnswer | undefined> {
  try {
    const answer = await api<ActionAnswer>(`/api/pipeline/candidates/${encodeURIComponent(id)}/action`, { action, ...extra });
    reload();
    return answer;
  } catch (error) {
    failed(error);
    return undefined;
  }
}

/** Starts a one-time download link; the browser's own download takes the stream. */
export async function download(kind: "export" | "dataset" | "activity"): Promise<void> {
  try {
    const ticket = await api<{ url: string }>("/api/pipeline/export-ticket", { kind });
    if (!/^\/export\/[0-9a-f]{64}$/.test(ticket.url)) throw new Error("The server sent an unexpected link.");
    window.location.assign(ticket.url);
  } catch (error) {
    failed(error);
  }
}

/** Reloaded only after a form's own save, never by actions elsewhere or the poll. */
export const [formVersion, setFormVersion] = createSignal(0);

export function reloadForms(): void {
  setFormVersion((v) => v + 1);
  reload();
}
