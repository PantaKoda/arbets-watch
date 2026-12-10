// @vitest-environment node
// The colour themes, checked by the same script as `npm run contrast` (it reads themes.css from disk, hence node).
import { describe, expect, test } from "vitest";
import { checkTheme, contrast, readThemes } from "../scripts/contrast.mjs";
import { DARK_THEMES, LIGHT_THEMES } from "./theme";

const themes = readThemes();

describe("palettes", () => {
  test("there are at least five light and five dark themes, each with a palette of its own", () => {
    expect(LIGHT_THEMES.length).toBeGreaterThanOrEqual(5);
    expect(DARK_THEMES.length).toBeGreaterThanOrEqual(5);
    const ids = [...LIGHT_THEMES.map((t) => `light-${t.name}`), ...DARK_THEMES.map((t) => `dark-${t.name}`)];
    expect([...themes.keys()].sort()).toEqual([...ids].sort());
    // Complete palettes, not an accent swap: backgrounds, surfaces and text differ between themes of a mode.
    for (const mode of ["light", "dark"]) {
      const of = (token: string) => new Set(ids.filter((id) => id.startsWith(mode)).map((id) => themes.get(id)![token]));
      expect(of("--bg").size, `${mode} --bg`).toBeGreaterThanOrEqual(5);
      expect(of("--surface-sunken").size, `${mode} --surface-sunken`).toBeGreaterThanOrEqual(5);
      expect(of("--accent").size, `${mode} --accent`).toBeGreaterThanOrEqual(5);
    }
  });

  test.each([...themes.keys()])("%s meets WCAG AA for text and controls", (id) => {
    expect(checkTheme(themes.get(id)!)).toEqual([]);
  });

  test("the checker counts contrast the way WCAG does", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#767676", "#ffffff")).toBeGreaterThan(4.5);
    expect(contrast("#777777", "#ffffff")).toBeLessThan(4.5);
    expect(checkTheme({ "--text": "#000000" })[0]).toMatch(/missing/);
  });
});
