// Checks every colour theme in src/themes.css against WCAG 2.2 AA: 4.5:1 for text, 3:1 for control outlines, focus
// rings and other non-text marks. Run with `npm run contrast`; the unit tests run the same check (contrast.test.ts).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TEXT = 4.5;
const UI = 3;

/** [foreground, background, minimum, what it is] for every pairing the stylesheet paints. */
export const PAIRS = [
  ["--text", "--bg", TEXT, "body text"],
  ["--text", "--surface", TEXT, "text on cards"],
  ["--text", "--surface-raised", TEXT, "text in menus"],
  ["--text", "--surface-sunken", TEXT, "text in wells"],
  ["--text", "--accent-soft", TEXT, "current menu item"],
  ["--text-muted", "--bg", TEXT, "secondary text"],
  ["--text-muted", "--surface", TEXT, "secondary text on cards"],
  ["--text-muted", "--surface-raised", TEXT, "secondary text in menus"],
  ["--text-muted", "--surface-sunken", TEXT, "secondary text in wells"],
  ["--accent-ink", "--bg", TEXT, "links"],
  ["--accent-ink", "--surface", TEXT, "links on cards"],
  ["--accent-ink", "--surface-raised", TEXT, "links in menus"],
  ["--accent-ink", "--accent-soft", TEXT, "accent text on tint"],
  ["--on-accent", "--accent", TEXT, "primary buttons"],
  ["--ok", "--ok-soft", TEXT, "success badges"],
  ["--ok", "--surface", TEXT, "success text"],
  ["--warn", "--warn-soft", TEXT, "warning badges"],
  ["--warn", "--surface", TEXT, "warning text"],
  ["--warn", "--bg", TEXT, "warning banners' text"],
  ["--danger", "--danger-soft", TEXT, "error badges"],
  ["--danger", "--surface", TEXT, "error text"],
  ["--danger", "--bg", TEXT, "error text on the page"],
  ["--on-danger", "--danger", TEXT, "danger buttons, error notices"],
  ["--text", "--ok-soft", TEXT, "text in success callouts"],
  ["--text", "--warn-soft", TEXT, "text in warning callouts"],
  ["--text", "--danger-soft", TEXT, "text in error callouts"],
  ["--bg", "--text", TEXT, "the notice (inverted)"],
  ["--accent-ink", "--surface-sunken", TEXT, "menu link on hover"],
  ["--text-muted", "--accent-soft", TEXT, "secondary text in tinted rows"],
  ["--border-strong", "--surface", UI, "field and checkbox outlines"],
  ["--border-strong", "--bg", UI, "outlines on the page"],
  ["--border-strong", "--surface-sunken", UI, "outlines in wells"],
  ["--accent", "--surface", UI, "checked boxes, current markers"],
  ["--accent", "--bg", UI, "current markers on the page"],
  ["--focus", "--bg", UI, "focus ring on the page"],
  ["--focus", "--surface", UI, "focus ring on cards"],
  ["--focus", "--surface-raised", UI, "focus ring in menus"],
];

export const REQUIRED = [...new Set(PAIRS.flatMap(([fg, bg]) => [fg, bg]))];

/** Every theme block: `[data-theme="mode-name"] { --token: #rrggbb; ... }`. */
export function parseThemes(css) {
  const themes = new Map();
  const block = /([^{}]+)\{([^{}]*)\}/g;
  for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(block)) {
    const id = /\[data-theme="([a-z]+-[a-z]+)"\]/.exec(selector)?.[1];
    if (!id) continue;
    const vars = {};
    for (const [, name, value] of body.matchAll(/(--[a-z-]+)\s*:\s*([^;]+);/g)) vars[name] = value.trim();
    themes.set(id, vars);
  }
  return themes;
}

function channel(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`Not a #rrggbb colour: ${hex}`);
  const [r, g, b] = m.slice(1).map((h) => channel(Number.parseInt(h, 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Problems with one theme: missing tokens, values that aren't #rrggbb, and pairs under their minimum. */
export function checkTheme(vars) {
  const problems = [];
  for (const name of REQUIRED) {
    if (!/^#[0-9a-f]{6}$/i.test(vars[name] ?? "")) problems.push(`${name} is missing or not #rrggbb`);
  }
  if (problems.length > 0) return problems;
  for (const [fg, bg, min, what] of PAIRS) {
    const ratio = contrast(vars[fg], vars[bg]);
    if (ratio < min) problems.push(`${what}: ${fg} on ${bg} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
  }
  return problems;
}

export function readThemes() {
  return parseThemes(readFileSync(new URL("../src/themes.css", import.meta.url), "utf8"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const themes = readThemes();
  let failed = 0;
  for (const [id, vars] of themes) {
    const problems = checkTheme(vars);
    const lowest = problems.length === 0 ? Math.min(...PAIRS.filter((p) => p[2] === TEXT).map(([fg, bg]) => contrast(vars[fg], vars[bg]))) : 0;
    console.log(problems.length === 0 ? `ok    ${id.padEnd(16)} lowest text contrast ${lowest.toFixed(2)}:1` : `FAIL  ${id}`);
    for (const p of problems) console.log(`        ${p}`);
    failed += problems.length > 0 ? 1 : 0;
  }
  console.log(`${themes.size} themes, ${failed} failing`);
  process.exitCode = failed > 0 ? 1 : 0;
}
