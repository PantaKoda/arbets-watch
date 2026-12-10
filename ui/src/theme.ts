// The colour theme of this device: a mode (System, Light, Dark) and one palette for each of light and dark, kept in
// localStorage. public/theme-boot.js applies the same choice before first paint; this keeps it applied afterwards.
import { createSignal } from "solid-js";

export type Mode = "system" | "light" | "dark";

export interface ThemeInfo {
  name: string;
  label: string;
  note: string;
}

/** The palettes in themes.css; ids there are "<light|dark>-<name>". */
export const LIGHT_THEMES: readonly ThemeInfo[] = [
  { name: "daylight", label: "Daylight", note: "Cool grey, blue accent" },
  { name: "meadow", label: "Meadow", note: "Soft green" },
  { name: "sand", label: "Sand", note: "Warm paper, rust accent" },
  { name: "lavender", label: "Lavender", note: "Lilac, violet accent" },
  { name: "harbour", label: "Harbour", note: "Sea mist, teal accent" },
  { name: "rose", label: "Rose", note: "Blush, raspberry accent" },
];

export const DARK_THEMES: readonly ThemeInfo[] = [
  { name: "night", label: "Night", note: "Slate, blue accent" },
  { name: "forest", label: "Forest", note: "Deep green" },
  { name: "ember", label: "Ember", note: "Charcoal, orange accent" },
  { name: "plum", label: "Plum", note: "Aubergine, violet accent" },
  { name: "deepsea", label: "Deep sea", note: "Ink blue, cyan accent" },
  { name: "graphite", label: "Graphite", note: "Neutral black, amber accent" },
];

export interface ThemeChoice {
  mode: Mode;
  light: string;
  dark: string;
}

export const STORAGE_KEY = "arbetswatch.theme";
export const DEFAULT_CHOICE: ThemeChoice = { mode: "system", light: "daylight", dark: "night" };

/** A stored choice, with anything unknown replaced by the default. */
export function readChoice(raw: string | null): ThemeChoice {
  let saved: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (parsed !== null && typeof parsed === "object") saved = parsed as Record<string, unknown>;
  } catch {
    saved = {};
  }
  const known = (list: readonly ThemeInfo[], value: unknown, fallback: string) =>
    typeof value === "string" && list.some((t) => t.name === value) ? value : fallback;
  return {
    mode: saved.mode === "light" || saved.mode === "dark" ? saved.mode : "system",
    light: known(LIGHT_THEMES, saved.light, DEFAULT_CHOICE.light),
    dark: known(DARK_THEMES, saved.dark, DEFAULT_CHOICE.dark),
  };
}

/** The palette shown for a choice, given whether the system prefers dark. */
export function resolveTheme(choice: ThemeChoice, systemDark: boolean): { mode: "light" | "dark"; id: string } {
  const mode = choice.mode === "system" ? (systemDark ? "dark" : "light") : choice.mode;
  return { mode, id: `${mode}-${mode === "dark" ? choice.dark : choice.light}` };
}

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined; // Storage blocked: the choice lasts for this visit only.
  }
}

const darkQuery = () => (typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : undefined);

// The choice itself, read at once by the functions below; the signal tells the pages showing it (writes to it settle later).
let current = readChoice(storage()?.getItem(STORAGE_KEY) ?? null);

export const [themeChoice, setThemeChoiceSignal] = createSignal<ThemeChoice>(current);

export function applyTheme(choice: ThemeChoice = current): void {
  const { mode, id } = resolveTheme(choice, darkQuery()?.matches ?? false);
  const root = document.documentElement;
  root.setAttribute("data-mode", mode);
  root.setAttribute("data-theme", id);
}

export function setThemeChoice(update: Partial<ThemeChoice>): void {
  const next = { ...current, ...update };
  current = next;
  setThemeChoiceSignal(next);
  storage()?.setItem(STORAGE_KEY, JSON.stringify(next));
  applyTheme(next);
}

/** Follows the system's light or dark setting while the mode is System. */
export function watchSystemTheme(): () => void {
  const query = darkQuery();
  if (!query) return () => undefined;
  const changed = () => {
    if (current.mode === "system") applyTheme();
  };
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}
