// Every screen's address. Paths here are under the base /app; links in the app write the full /app/... address.
import { createRouter, defineRoutes, type RouterHistory } from "@solidjs/router";
import {
  EmployersPage, EmploymentPage, FilePage, FiltersLayout, FiltersOverview, HoursPage, OldSearchPartPage, PlacesPage, PreviewPage, RepostsPage,
  RequirementsPage, RerunPage, SearchOccupationsPage, SearchPage, SearchWordsPage,
} from "./Filters";
import { HelpPage } from "./Help";
import { TemplatesPage } from "./TemplatesPage";
import { AdScreen, CheckScreen, LISTS, ListScreen, NoReplyScreen } from "./Lists";
import { BASE } from "./nav";
import { ApplicationsPage, HidingPage, PreferencesPage, VersionsPage } from "./Rating";
import { NotFoundPage, SectionPage, StartPage } from "./Sections";
import { AppearancePage, DownloadsPage, EnglishPage, PcPage, StoragePage } from "./SettingsPages";
import { Shell } from "./Shell";

export const routes = defineRoutes([
  { path: "/", component: StartPage },
  { path: "/review/:id?", component: () => <ListScreen list={LISTS.review} /> },
  { path: "/papers/:id?", component: () => <ListScreen list={LISTS.papers} /> },
  { path: "/applied/:id?", component: () => <ListScreen list={LISTS.applied} /> },
  { path: "/ad/:id", component: AdScreen },
  { path: "/lists", component: () => <SectionPage id="lists" /> },
  { path: "/lists/skipped/:id?", component: () => <ListScreen list={LISTS.skipped} /> },
  { path: "/lists/filtered/:id?", component: () => <ListScreen list={LISTS.filtered} /> },
  { path: "/lists/hidden/:id?", component: () => <ListScreen list={LISTS.hidden} /> },
  { path: "/lists/check/:id?", component: CheckScreen },
  { path: "/lists/no-reply/:id?", component: NoReplyScreen },
  {
    path: "/filters",
    component: FiltersLayout,
    children: [
      { path: "/", component: FiltersOverview },
      { path: "/templates", component: TemplatesPage },
      { path: "/places", component: PlacesPage },
      { path: "/hours", component: HoursPage },
      { path: "/employment", component: EmploymentPage },
      { path: "/employers", component: EmployersPage },
      { path: "/requirements", component: RequirementsPage },
      { path: "/reposts", component: RepostsPage },
      { path: "/searches/:id", component: SearchPage },
      { path: "/searches/:id/occupations", component: SearchOccupationsPage },
      { path: "/searches/:id/title", component: () => <SearchWordsPage field="title" /> },
      { path: "/searches/:id/description", component: () => <SearchWordsPage field="description" /> },
      // Addresses from before searches.
      { path: "/title", component: () => <OldSearchPartPage part="title" /> },
      { path: "/description", component: () => <OldSearchPartPage part="description" /> },
      { path: "/occupations", component: () => <OldSearchPartPage part="occupations" /> },
      { path: "/preview", component: PreviewPage },
      { path: "/rerun", component: RerunPage },
      { path: "/file", component: FilePage },
      { path: "*rest", component: NotFoundPage },
    ],
  },
  { path: "/rating", component: () => <SectionPage id="rating" /> },
  { path: "/rating/preferences", component: PreferencesPage },
  { path: "/rating/versions", component: VersionsPage },
  { path: "/rating/hiding", component: HidingPage },
  { path: "/settings", component: () => <SectionPage id="settings" /> },
  { path: "/settings/appearance", component: AppearancePage },
  { path: "/settings/applications", component: ApplicationsPage },
  { path: "/settings/english", component: EnglishPage },
  { path: "/settings/storage", component: StoragePage },
  { path: "/settings/downloads", component: DownloadsPage },
  { path: "/settings/pc", component: PcPage },
  { path: "/help", component: HelpPage },
  { path: "*rest", component: NotFoundPage },
]);

export function makeRouter(history?: RouterHistory) {
  return createRouter({ routes, base: BASE, history });
}

/** The app: the router, with the shell around whichever page the address names. */
export function App(props: { history?: RouterHistory }) {
  const Router = makeRouter(props.history);
  return <Router>{(route) => <Shell>{route.children}</Shell>}</Router>;
}
