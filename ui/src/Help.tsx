// "How it works": a short guide in plain words, mostly about the filters. Every statement here describes what the
// server does; the cases about missing information are pinned by RuleEngineTests
// (Ads_with_missing_information_are_treated_as_the_help_page_says). Change the text when the behaviour changes.
import type { JSX } from "@solidjs/web";
import { For } from "solid-js";
import { Icon, type IconName } from "./Icon";
import { to } from "./nav";
import { PageHeader } from "./Page";

/** The page's sections, in order: their anchors are part of the address and other pages link to them. */
export const HELP_SECTIONS = [
  { id: "idea", title: "The idea" },
  { id: "filters", title: "Filters" },
  { id: "combine", title: "How filters combine" },
  { id: "missing", title: "When an ad leaves something out" },
  { id: "change", title: "Changing filters, step by step" },
  { id: "rating", title: "Filters and the rating" },
  { id: "reviewing", title: "Reviewing ads" },
  { id: "applying", title: "After you apply" },
  { id: "status", title: "The status" },
] as const;

export type HelpSection = (typeof HELP_SECTIONS)[number]["id"];

/** The address of one section of this page. */
export function helpHref(section: HelpSection): string {
  return `${to("/help")}#${section}`;
}

function HelpPart(props: { id: HelpSection; children: JSX.Element }) {
  const title = HELP_SECTIONS.find((s) => s.id === props.id)!.title;
  return (
    <section class="panel help-section" id={props.id} aria-labelledby={`${props.id}-title`}>
      <h2 class="panel-title" id={`${props.id}-title`}>
        <a class="anchor-link" href={helpHref(props.id)}>
          {title}
        </a>
      </h2>
      {props.children}
    </section>
  );
}

type FilterGroup = { icon: IconName; name: string; href: string; does: string; example: string };

/** The shared rules: every ad must pass them, whichever search it fits. */
const SHARED_GROUPS: readonly FilterGroup[] = [
  {
    icon: "map",
    name: "Places",
    href: "/filters/places",
    does: "Län and municipalities. A whole län also takes ads that only name the län.",
    example: "Göteborg, Mölndal and all of Hallands län.",
  },
  {
    icon: "clock",
    name: "Working hours",
    href: "/filters/hours",
    does: "Full time, part time, and ads that don't say.",
    example: "Full time and Not given: part-time jobs stay out, ads that don't say stay in.",
  },
  {
    icon: "briefcase",
    name: "Employment type and duration",
    href: "/filters/employment",
    does: "Keep only, or drop, kinds of employment and durations, as Platsbanken labels them.",
    example: "Drop Behovsanställning.",
  },
  {
    icon: "building",
    name: "Employers",
    href: "/filters/employers",
    does: "Employers to leave out, by name or organisation number.",
    example: "“bemanning” leaves out every employer with that in its name.",
  },
  {
    icon: "badge",
    name: "Requirements",
    href: "/filters/requirements",
    does: "Leave out ads that say they require a driving licence, or previous experience.",
    example: "No licence? Switch on the driving licence rule.",
  },
  {
    icon: "repeat",
    name: "Reposts",
    href: "/filters/reposts",
    does: "When an employer posts the same title again within 30 days (you can change the days), the later ad is marked as a repost and kept out. On from the start.",
    example: "The same job posted again two weeks later shows up once.",
  },
];

/** What each search has of its own. */
const SEARCH_GROUPS: readonly FilterGroup[] = [
  {
    icon: "briefcase",
    name: "Occupations",
    href: "/filters#searches",
    does: "Keep only, or leave out, chosen occupation fields and groups, as Platsbanken labels them.",
    example: "Keep only the group Lager- och terminalpersonal.",
  },
  {
    icon: "text",
    name: "Title words",
    href: "/filters#searches",
    does: "Words the title must have, or must not have.",
    example: "Must contain “utvecklare” keeps Systemutvecklare and Webbutvecklare; must not contain “senior” leaves out Senior utvecklare.",
  },
  {
    icon: "papers",
    name: "Description words",
    href: "/filters#searches",
    does: "The same, for the ad's full text.",
    example: "Must contain “python” keeps only ads that mention Python somewhere in the text.",
  },
];

function GroupList(props: { label: string; groups: readonly FilterGroup[] }) {
  return (
    <ul class="help-groups" aria-label={props.label}>
      <For each={props.groups}>
        {(g) => (
          <li>
            <span class="rule-icon">
              <Icon name={g.icon} />
            </span>
            <div>
              <a class="help-group-name" href={to(g.href)}>
                {g.name}
              </a>
              <p>{g.does}</p>
              <p class="muted small">Example: {g.example}</p>
            </div>
          </li>
        )}
      </For>
    </ul>
  );
}

export function HelpPage() {
  return (
    <>
      <PageHeader title="How it works" lead="A two-minute guide to the site, and most of all to the filters." />
      <nav class="help-contents" aria-label="On this page">
        <ol>
          <For each={HELP_SECTIONS}>
            {(s) => (
              <li>
                <a href={helpHref(s.id)}>{s.title}</a>
              </li>
            )}
          </For>
        </ol>
      </nav>

      <div class="help stack">
        <HelpPart id="idea">
          <ol class="help-steps">
            <li>The server downloads every current job ad from Platsbanken and keeps checking for new ones.</li>
            <li>Your filters decide which new ads reach To review.</li>
            <li>You read them and choose: Prepare papers, or Skip.</li>
            <li>Scripts on your PC rate the new ads, and write a CV and cover letter for the ones you chose.</li>
            <li>You send the application yourself, then mark it here with “I applied”.</li>
          </ol>
          <p class="help-note">
            <Icon name="info" size={18} />
            <span>This site never sends an application, an email or anything else to an employer.</span>
          </p>
        </HelpPart>

        <HelpPart id="filters">
          <p>
            Filters are fixed rules about facts in an ad: where the job is, its hours, its words. They come in two kinds. <strong>Shared rules</strong>{" "}
            apply to every ad. <strong>Searches</strong> say what kind of job you want, one search per kind: an ad is kept when it passes the shared
            rules and fits any one of your searches. So a Python developer search and a warehouse search can sit side by side, and a warehouse ad
            doesn't have to mention Python.
          </p>
          <p>
            A kept ad goes to To review with a label for each search it fits, and the lists can be narrowed to one search. An ad that fails goes to{" "}
            <a href={to("/lists/filtered")}>Lists → Filtered out</a>, with the rule and the reason; one that fits none of your searches says so, and
            names the search it came closest to. New ads outside your places or working hours are not brought in at all, so you won't see them
            anywhere here. With no searches, the shared rules alone decide.
          </p>
          <h3>Shared rules</h3>
          <GroupList label="Shared rules" groups={SHARED_GROUPS} />
          <h3>Each search</h3>
          <p class="muted small">
            Open a search under <a href={`${to("/filters")}#searches`}>Filters → Searches</a> to change these. A search with no rules fits every ad.
          </p>
          <GroupList label="The rules of a search" groups={SEARCH_GROUPS} />
        </HelpPart>

        <HelpPart id="combine">
          <ul class="help-list">
            <li>
              <strong>Several places mean any of them.</strong> Göteborg and Mölndal keeps ads in either.
            </li>
            <li>
              <strong>Shared rules must all pass.</strong> An ad must be in your places, and have your hours, and pass the employment, employer and
              requirement rules.
            </li>
            <li>
              <strong>Several searches mean any of them.</strong> Within one search every rule must pass; across searches, fitting one is enough. An ad
              that fits two gets both labels.
            </li>
            <li>
              <strong>“Must contain one of”</strong>: at least one word on the list must appear, for that search. An empty list asks for nothing.
            </li>
            <li>
              <strong>“Must not contain”</strong>: any one word on the list means the ad doesn't fit that search. If an ad matches both lists of a
              search, it doesn't fit it; another search can still keep it.
            </li>
            <li>
              <strong>Words are found inside longer words, and capitals don't matter.</strong> “lärare” also matches Förskollärare, and “chef” also
              drops Kökschef: choose words with care.
            </li>
          </ul>
        </HelpPart>

        <HelpPart id="missing">
          <ul class="help-list">
            <li>
              <strong>No place given:</strong> kept only with All of Sweden. Ads for jobs abroad are never kept.
            </li>
            <li>
              <strong>Only the län given:</strong> kept if you chose the whole län, not if you chose some of its municipalities.
            </li>
            <li>
              <strong>Hours not given:</strong> kept only if Not given is ticked.
            </li>
            <li>
              <strong>Occupation, employment or duration not given:</strong> “Keep only these” drops the ad; “Drop these” keeps it.
            </li>
            <li>
              <strong>Driving licence or experience not mentioned:</strong> kept. Only an ad that says it requires them is dropped.
            </li>
            <li>
              <strong>“Fetching details”:</strong> a new ad has passed places and hours, and its details are on their way. The other rules run when they
              arrive, so it may still move to Filtered out. If they can't be fetched within about four hours, the ad is decided on its title and
              employer name, and “Why it is here” says what wasn't checked.
            </li>
          </ul>
        </HelpPart>

        <HelpPart id="change">
          <ol class="help-steps">
            <li>
              Open a shared rule or a search under <a href={to("/filters")}>Filters</a> and change it, or add a search. Nothing is used yet: a bar
              at the bottom says how many parts you changed.
            </li>
            <li>
              <strong>Preview</strong> tries your changes on every ad of the last 30 days (you can change the days) and shows how many would be
              kept, by each search, and how many dropped by which rule, with examples. When some ads' details aren't known yet, it says so and gives
              the number kept as a range. <strong>A preview only counts.</strong> It changes nothing, and its numbers are not ads in To review: no
              ad arrives there until you save.
            </li>
            <li>
              <strong>Save.</strong> Only the exact rules you previewed can be saved. From then on, new ads are decided with them. Saving also{" "}
              <strong>brings in</strong> the ads of the days you previewed (on unless you switch it off): you land in To review, a bar shows how
              many ad texts have been read, and the ads that pass appear as they are read, about 25 a minute, the likely matches first.
            </li>
            <li>
              <strong>Re-run</strong>, if you want earlier ads decided again later. Ads already here keep their old decision until you do. A re-run
              moves ads you haven't acted on and the PC hasn't rated between To review and Filtered out, and brings in earlier ads that now pass.
            </li>
          </ol>
          <p>
            Saved filters on their own decide only ads published from then on. If you saved without bringing in, To review says so and offers to
            bring in the last few days where it stands; <a href={to("/filters/rerun")}>Re-run</a> does the same.
          </p>
          <p>
            An ad's own text is under <strong>About the job</strong> when you open it, right after why it is here. While the text is still being
            fetched the ad says so, and the text fills in by itself.
          </p>
          <p>
            With a DeepL key on the server, ads can be read in <strong>English</strong>: titles in the lists, and an ad's text when you open it.
            Each ad has a switch back to the original Swedish. Choose what is translated under{" "}
            <a href={to("/settings/english")}>Settings → English</a>. Search words stay Swedish: filters and searches match the ad's original
            Swedish text, never the translation.
          </p>
          <p>
            <strong>Templates</strong> are example searches for common jobs, such as Python developer, warehouse staff or cleaner. They are examples
            to adapt, not finished filters: each one is a search with occupations and title or text words, never places or hours, and says what it
            leaves out. Tick several, for different kinds of job, and add them together: each becomes a search of its own, as unsaved changes, and you
            preview and save as above. See <a href={to("/filters/templates")}>Filters → Templates</a>.
          </p>
          <p>
            <strong>Nothing is deleted by a filter.</strong> In Filtered out, “Should have been kept” moves an ad to To review. Filtered-out ads you
            never touch are cleared after 30 days (<a href={to("/settings/storage")}>Settings → Storage</a>).
          </p>
          <p class="help-note">
            <Icon name="star" size={18} />
            <span>
              <strong>Start broad, then narrow.</strong> Set places and hours, save, and see what arrives for a few days. Then add one rule at a time,
              preview it, and look in Filtered out now and then for ads you would have wanted.
            </span>
          </p>
        </HelpPart>

        <HelpPart id="rating">
          <ul class="help-list">
            <li>
              <strong>Filters</strong> decide what gets in, by fixed facts. You set them under <a href={to("/filters")}>Filters</a>.
            </li>
            <li>
              <strong>The rating</strong> is done by a script on your PC. It reads each new ad against what you wrote under{" "}
              <a href={to("/rating/preferences")}>Rating → Preferences</a> and gives it strong, possible or no, with a score. It only sorts To
              review: strong first, then possible, then ads not rated yet, then no.
            </li>
            <li>
              Nothing is hidden by the rating unless you choose so under <a href={to("/rating/hiding")}>Rating → Hiding</a>. Hidden ads wait in
              Lists → Hidden by rating, and a weekly check asks whether a few of them were right to hide.
            </li>
          </ul>
        </HelpPart>

        <HelpPart id="reviewing">
          <ul class="help-list">
            <li>
              <strong>Prepare papers</strong> moves the ad to <a href={to("/papers")}>Papers</a>. The PC writes them; if that fails, “Try again”
              appears.
            </li>
            <li>
              <strong>Skip</strong> moves it to Lists → Skipped. You can then tap a reason (wrong field, too far, and so on); reasons are optional.
              A skipped ad can still be prepared later.
            </li>
            <li>
              <strong>Undo</strong> takes back your last move. It appears in the message at the bottom and on the ad.
            </li>
            <li>
              <strong>Redo papers</strong>: when papers are ready but need changes, send them back with a note saying what to change.
            </li>
          </ul>
        </HelpPart>

        <HelpPart id="applying">
          <ul class="help-list">
            <li>
              When you have sent an application yourself, open the ad and tap <strong>I applied</strong>. It is dated today; you can edit the date in
              the ad's history.
            </li>
            <li>
              <strong>Add to history</strong> records what happened next: an interview invitation, a rejection, an offer, no reply, or that you decided
              not to apply. Each has a date and an optional note, and can be edited or removed.
            </li>
            <li>
              <strong>No reply:</strong> after four weeks without an answer (change this under{" "}
              <a href={to("/settings/applications")}>Settings → Applications</a>), the application shows in Lists → No reply yet. Nothing is recorded
              until you confirm it.
            </li>
          </ul>
        </HelpPart>

        <HelpPart id="status">
          <ul class="help-list">
            <li>
              <strong>Ads refreshed</strong>, in the top bar: when the server last got new and changed ads from Platsbanken.
            </li>
            <li>
              <strong>PC seen</strong>, in the status and the footer: when a script on your PC last contacted the server.
            </li>
            <li>
              Ads are rated and papers written only while the PC is on. When it is off, new ads still arrive and you can review them; ratings and
              papers wait.
            </li>
            <li>The dot turns amber when the ads haven't been refreshed for an hour, or the PC hasn't been seen for a day.</li>
          </ul>
        </HelpPart>
      </div>
    </>
  );
}
