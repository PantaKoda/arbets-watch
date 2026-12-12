// The menu: top-level links and groups with their pages. The navigation bar, the phone's drawer, the section pages
// and the router's tests all read this, so a page in the menu is a page that exists.

export const BASE = "/app";

/** A full address under the app, as links and the server see it. */
export function to(path: string): string {
  return path === "/" ? `${BASE}/` : `${BASE}${path}`;
}

export interface NavLink {
  label: string;
  href: string;
  hint?: string;
  /** A count from the status, shown next to the label. */
  count?: string;
}

export interface NavGroup {
  id: string;
  label: string;
  /** The section's own page, which lists its pages. */
  href: string;
  hint: string;
  items: NavLink[];
}

export type NavEntry = NavLink | NavGroup;

export function isGroup(entry: NavEntry): entry is NavGroup {
  return "items" in entry;
}

export const NAV: readonly NavEntry[] = [
  { label: "Review", href: to("/review"), count: "review", hint: "New ads your filters kept, best first." },
  { label: "Papers", href: to("/papers"), count: "progress", hint: "Ads you sent to have papers written." },
  { label: "Applied", href: to("/applied"), hint: "Applications and what happened next." },
  {
    id: "lists",
    label: "Lists",
    href: to("/lists"),
    hint: "Everything that left To review.",
    items: [
      { label: "Skipped", href: to("/lists/skipped"), count: "rejected", hint: "Ads you skipped or a rating turned down." },
      { label: "Filtered out", href: to("/lists/filtered"), count: "filtered", hint: "Dropped by your filters, with the rule." },
      { label: "Hidden by rating", href: to("/lists/hidden"), count: "hidden", hint: "Left out of To review by your hiding setting." },
      { label: "Weekly check", href: to("/lists/check"), hint: "Were the hidden ads right to hide?" },
      { label: "No reply yet", href: to("/lists/no-reply"), hint: "Applications with no answer for a while." },
    ],
  },
  {
    id: "filters",
    label: "Filters",
    href: to("/filters"),
    hint: "Places, working hours and what kind of job to watch.",
    items: [
      { label: "Filters", href: to("/filters"), hint: "Places, hours, searches and optional rules on one page." },
      { label: "Templates", href: to("/filters/templates"), hint: "Example searches for common jobs; add several at once." },
      { label: "Preview", href: to("/filters/preview"), hint: "Test changes on recent ads." },
      { label: "Import or export", href: to("/filters/file"), hint: "Rules as a file." },
    ],
  },
  {
    id: "rating",
    label: "Rating",
    href: to("/rating"),
    hint: "What the PC's rating script reads, and what a low rating does.",
    items: [
      { label: "Preferences", href: to("/rating/preferences"), hint: "What you want and don't want, in your words." },
      { label: "Earlier versions", href: to("/rating/versions"), hint: "Every saved version of the preferences." },
      { label: "Hiding", href: to("/rating/hiding"), hint: "Hide low-rated ads, and what that would have hidden." },
    ],
  },
  {
    id: "settings",
    label: "Settings",
    href: to("/settings"),
    hint: "This device's look, and the server's storage.",
    items: [
      { label: "Appearance", href: to("/settings/appearance"), hint: "Light, dark and colour themes." },
      { label: "Applications", href: to("/settings/applications"), hint: "When to suggest “no reply”." },
      { label: "English", href: to("/settings/english"), hint: "Ads translated from Swedish by DeepL." },
      { label: "Storage", href: to("/settings/storage"), hint: "Space used, retention and clearing." },
      { label: "Downloads", href: to("/settings/downloads"), hint: "Backup, data set and activity report." },
      { label: "The PC", href: to("/settings/pc"), hint: "When the PC's scripts were last seen." },
    ],
  },
  { label: "Help", href: to("/help"), hint: "How the site works, and how the filters decide." },
];

/** Whether a menu link is the current page: the same address, or an ad opened from its list. */
export function isCurrent(href: string, pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || BASE;
  // A link to a part of a page (Filters → Searches) is current on the pages beneath that part: /filters/searches/….
  const [page, part] = href.split("#");
  if (part) return path.startsWith(`${page!.replace(/\/+$/, "")}/${part}/`);
  const target = href.replace(/\/+$/, "");
  if (path === target) return true;
  // A section's overview link is current only on itself; list links stay current while one of their ads is open.
  const sectionRoot = NAV.some((e) => isGroup(e) && e.href === target);
  return !sectionRoot && path.startsWith(`${target}/`);
}

/** The group a page belongs to, for opening its submenu on the phone and marking its menu. */
export function groupOf(pathname: string): NavGroup | undefined {
  return NAV.filter(isGroup).find((g) => pathname === g.href || pathname.startsWith(`${g.href}/`));
}

/** Every page the menu links to. */
export function allLinks(): NavLink[] {
  return NAV.flatMap((e) => (isGroup(e) ? [{ label: e.label, href: e.href }, ...e.items] : [e]));
}
