import { afterEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_CHOICE, STORAGE_KEY, applyTheme, readChoice, resolveTheme, setThemeChoice } from "./theme";

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-mode");
  document.documentElement.removeAttribute("data-theme");
  vi.unstubAllGlobals();
});

describe("the choice", () => {
  test("a stored choice is read safely, anything unknown falling back to the default", () => {
    expect(readChoice(null)).toEqual(DEFAULT_CHOICE);
    expect(readChoice("not json")).toEqual(DEFAULT_CHOICE);
    expect(readChoice('{"mode":"dark","light":"sand","dark":"ember"}')).toEqual({ mode: "dark", light: "sand", dark: "ember" });
    expect(readChoice('{"mode":"neon","light":"<b>","dark":"night"}')).toEqual({ mode: "system", light: "daylight", dark: "night" });
  });

  test("System follows the device; Light and Dark don't", () => {
    const choice = { mode: "system" as const, light: "meadow", dark: "plum" };
    expect(resolveTheme(choice, false)).toEqual({ mode: "light", id: "light-meadow" });
    expect(resolveTheme(choice, true)).toEqual({ mode: "dark", id: "dark-plum" });
    expect(resolveTheme({ ...choice, mode: "light" }, true)).toEqual({ mode: "light", id: "light-meadow" });
    expect(resolveTheme({ ...choice, mode: "dark" }, false)).toEqual({ mode: "dark", id: "dark-plum" });
  });

  test("choosing a theme applies it at once and keeps it on this device", () => {
    setThemeChoice({ mode: "dark", dark: "forest" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark-forest");
    expect(document.documentElement.getAttribute("data-mode")).toBe("dark");
    expect(readChoice(localStorage.getItem(STORAGE_KEY))).toMatchObject({ mode: "dark", dark: "forest" });
    setThemeChoice({ mode: "light", light: "rose" });
    applyTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light-rose");
  });
});

describe("before first paint", () => {
  // The script runs when it loads, as in <head>: load it afresh each time.
  const runBoot = async () => {
    vi.resetModules();
    await import("../public/theme-boot.js");
  };
  const dark = (matches: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches && query.includes("dark"), media: query }));

  test("the boot script applies the stored theme the same way the app does", async () => {
    dark(false);
    for (const stored of [null, '{"mode":"dark","dark":"ember"}', '{"mode":"system","light":"harbour","dark":"deepsea"}', "{broken"]) {
      if (stored === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, stored);
      await runBoot();
      const expected = resolveTheme(readChoice(stored), false);
      expect(document.documentElement.getAttribute("data-theme"), String(stored)).toBe(expected.id);
      expect(document.documentElement.getAttribute("data-mode"), String(stored)).toBe(expected.mode);
    }
  });

  test("it follows a dark device, and never writes a name that isn't a plain word", async () => {
    dark(true);
    localStorage.setItem(STORAGE_KEY, '{"mode":"system","dark":"x\\" onload=\\"y"}');
    await runBoot();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark-night");
    expect(document.documentElement.getAttribute("data-mode")).toBe("dark");
  });
});
