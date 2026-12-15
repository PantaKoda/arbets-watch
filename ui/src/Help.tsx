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

/** The two hard API filters: places and working hours. */
const FILTER_GROUPS: readonly FilterGroup[] = [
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
      <PageHeader title="How it works" lead="A two-minute guide to the site and its filters." />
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
            <li>Your places and working hours decide which new ads reach To review.</li>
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
            Filters use only the two hard facts Platsbanken provides on every ad: <strong>Places</strong> and <strong>Working hours</strong>. Everything
            softer — role fit, wording, employer preferences — is left to your rating script and your own decisions.
          </p>
          <p>
            New ads outside your places or working hours are not brought in at all, so you won't see them anywhere here. If you tighten your filters later
            and re-run them, earlier ads that no longer fit move to <a href={to("/lists/filtered")}>Lists → Filtered out</a>.
          </p>
          <GroupList label="Filters" groups={FILTER_GROUPS} />
        </HelpPart>

        <HelpPart id="combine">
          <ul class="help-list">
            <li>
              <strong>Several places mean any of them.</strong> Göteborg and Mölndal keeps ads in either.
            </li>
            <li>
              <strong>Places and working hours must both match.</strong> An ad must be in one of your chosen places and have one of your chosen working
              hours.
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
          </ul>
        </HelpPart>

        <HelpPart id="change">
          <ol class="help-steps">
            <li>
              Open <a href={to("/filters")}>Filters</a>, choose your places and working hours, and click <strong>Save and show ads</strong>.
            </li>
            <li>
              <strong>Preview</strong> is optional: open it if you want to count how many recent ads would match before saving.{" "}
              <strong>A preview only counts</strong> and puts no ads in To review until you save.
            </li>
            <li>
              <strong>Save</strong> brings in matching ads from the last 30 days by default, and watches for new ones from then on.
            </li>
            <li>
              <strong>Re-run</strong> (<a href={to("/filters/rerun")}>Filters → Re-run</a>) applies your saved filters to earlier ads whenever you want
              later.
            </li>
          </ol>
          <p>
            With a DeepL key on the server, ads can be read in <strong>English</strong>: titles in the lists, and an ad's text when you open it. Each ad
            has a switch back to the original Swedish. Choose what is translated under <a href={to("/settings/english")}>Settings → English</a>.
          </p>
          <p>
            <strong>Nothing is deleted by a filter.</strong> In Filtered out, “Should have been kept” moves an ad back to To review.
          </p>
        </HelpPart>

        <HelpPart id="rating">
          <ul class="help-list">
            <li>
              <strong>Filters</strong> decide what gets in by places and working hours (<a href={to("/filters")}>Filters</a>).
            </li>
            <li>
              <strong>The rating</strong> is done by a script on your PC. It reads each new ad against what you wrote under{" "}
              <a href={to("/rating/preferences")}>Rating → Preferences</a> and gives it strong, possible or no, with a score. It only sorts To review:
              strong first, then possible, then ads not rated yet, then no.
            </li>
            <li>
              Nothing is hidden by the rating unless you choose so under <a href={to("/rating/hiding")}>Rating → Hiding</a>. Hidden ads wait in Lists →
              Hidden by rating, and a weekly check asks whether a few of them were right to hide.
            </li>
          </ul>
        </HelpPart>

        <HelpPart id="reviewing">
          <ul class="help-list">
            <li>
              <strong>Prepare papers</strong> moves the ad to <a href={to("/papers")}>Papers</a>. The PC writes them; if that fails, “Try again” appears.
            </li>
            <li>
              <strong>Skip</strong> moves it to Lists → Skipped. You can then tap a reason (wrong field, too far, and so on); reasons are optional. A
              skipped ad can still be prepared later.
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
              When you have sent an application yourself, open the ad and tap <strong>I applied</strong>. It is dated today; you can edit the date in the
              ad's history.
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
              Ads are rated and papers written only while the PC is on. When it is off, new ads still arrive and you can review them; ratings and papers
              wait.
            </li>
            <li>The dot turns amber when the ads haven't been refreshed for an hour, or the PC hasn't been seen for a day.</li>
          </ul>
        </HelpPart>
      </div>
    </>
  );
}
