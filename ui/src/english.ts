// English for ads: which language this device shows them in, and the server's translations of opened ads' texts.
// Translations come from DeepL through the server; they are untrusted text like the ads themselves and are only ever
// rendered as text. The choice of language is kept in localStorage, like the colour theme.
import { createSignal } from "solid-js";
import { api } from "./api";
import type { CandidateItem, TextAnswer, TranslationState } from "./types";

export type AdLanguage = "en" | "sv";

export const LANGUAGE_KEY = "arbetswatch.adLanguage";

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined; // Storage blocked: the choice lasts for this visit only.
  }
}

export function readLanguage(stored: string | null): AdLanguage {
  return stored === "sv" ? "sv" : "en";
}

const [language, setLanguageSignal] = createSignal<AdLanguage>(readLanguage(storage()?.getItem(LANGUAGE_KEY) ?? null));

export const adLanguage = language;

export function setAdLanguage(next: AdLanguage): void {
  setLanguageSignal(next);
  try {
    storage()?.setItem(LANGUAGE_KEY, next);
  } catch {
    // Not kept: the choice lasts for this visit.
  }
}

/** The server can translate (a DeepL key is set) and something is to be translated. */
export function translating(t: TranslationState | undefined): boolean {
  return t?.available === true && t.mode !== "off";
}

/** The ad's text is translated when opened (titles and descriptions). */
export function translatingText(t: TranslationState | undefined): boolean {
  return t?.available === true && t.mode === "all";
}

/** The title to show: the English one when English is chosen and there is one; otherwise the original. */
export function shownTitle(item: Pick<CandidateItem, "headline" | "headlineEnglish">, lang: AdLanguage = language()): { text: string; lang: AdLanguage; original?: string } {
  return lang === "en" && item.headlineEnglish ? { text: item.headlineEnglish, lang: "en", original: item.headline } : { text: item.headline, lang: "sv" };
}

/** A short, stable key for a text: an edited description is asked for again. */
export function textKey(id: string, text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${id}:${text.length}:${hash.toString(36)}`;
}

const answers = new Map<string, Promise<TextAnswer>>();

/**
 * The English of an opened ad's description, asked for once per text in this visit. A failure is forgotten, so opening
 * the ad again tries again; the server caches every translation, so asking again costs nothing.
 */
export function englishFor(id: string, text: string): Promise<TextAnswer> {
  const key = textKey(id, text);
  let answer = answers.get(key);
  if (!answer) {
    answer = api<TextAnswer>(`/api/pipeline/candidates/${encodeURIComponent(id)}/translate`, {})
      .catch((): TextAnswer => ({ status: "failed" }))
      .then((a) => {
        if (a.status === "failed" || a.status === "quota") answers.delete(key);
        return a;
      });
    answers.set(key, answer);
  }
  return answer;
}

/** For tests. */
export function forgetTranslations(): void {
  answers.clear();
}
