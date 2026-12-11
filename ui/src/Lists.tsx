// The ad lists (To review, Papers, Applied and the other lists), the weekly check and "no reply" suggestions. Each list
// has its own address with the page in it (?page=2), and an ad opens at the list's address plus its ID: beside the list
// on a wide screen, in its place on a phone.
import type { JSX } from "@solidjs/web";
import { useNavigate, useParams, useSearchParams } from "@solidjs/router";
import { Pagination, PaginationEllipsis, PaginationItem, PaginationLink, PaginationList, PaginationNext, PaginationPrevious } from "@ui-sdk/solid/pagination";
import { Errored, For, Loading, Match, Show, Switch, createMemo, createSignal, onSettled } from "solid-js";
import { runAction } from "./actions";
import { AdDetail, SearchBadges } from "./AdDetail";
import { api } from "./api";
import { Banners, type BannerKind } from "./Banners";
import { adLanguage, shownTitle } from "./english";
import { Icon, type IconName } from "./Icon";
import {
  MAX_DAYS, actionLabel, actionsFor, ageText, bringInView, dateText, deadlineText, isSearchId, pageFrom, ratingText, reviewEmpty, stateLabel, todayIso, whenText,
} from "./logic";
import { to } from "./nav";
import { EmptyState, Load, LoadingBlock, PageHeader } from "./Page";
import { useStatus } from "./Shell";
import { act, epoch, failed, now, poll, reload, reloadForms, say, tick } from "./state";
import type { BringInAnswer, CandidateItem, CandidatePage, Check, FollowUps, ProfileAnswer, SearchMatch } from "./types";

export const PAGE_SIZE = 25;

export interface ListDef {
  tab: string;
  title: string;
  path: string;
  lead: string;
  icon: IconName;
  empty: { title: string; text: string; action?: { label: string; href: string } };
  banners: readonly BannerKind[];
}

export const LISTS = {
  review: {
    tab: "review",
    title: "To review",
    path: to("/review"),
    lead: "New ads your filters kept: the best scores first, then the nearest deadline.",
    icon: "inbox",
    empty: { title: "Nothing to review", text: "New ads that pass your filters show up here as they are published.", action: { label: "Check your filters", href: to("/filters") } },
    banners: ["disk", "rules", "followups", "check"],
  },
  papers: {
    tab: "progress",
    title: "Papers",
    path: to("/papers"),
    lead: "Ads you sent to Prepare papers: waiting for the PC, being written, or ready.",
    icon: "papers",
    empty: { title: "No papers on the way", text: "Choose “Prepare papers” on an ad in To review, and the PC writes them." },
    banners: [],
  },
  applied: {
    tab: "applied",
    title: "Applied",
    path: to("/applied"),
    lead: "Ads you applied to. Open one to record interviews, answers and notes.",
    icon: "briefcase",
    empty: { title: "No applications yet", text: "Choose “I applied” on an ad, and its history starts here." },
    banners: ["followups"],
  },
  skipped: {
    tab: "rejected",
    title: "Skipped",
    path: to("/lists/skipped"),
    lead: "Ads you skipped, and earlier ones a rating turned down.",
    icon: "list",
    empty: { title: "Nothing skipped", text: "Skipped ads stay here, with your reasons." },
    banners: [],
  },
  filtered: {
    tab: "filtered",
    title: "Filtered out",
    path: to("/lists/filtered"),
    lead: "Dropped by your filters, with the rule responsible. “Should have been kept” moves an ad to To review and notes it against the rule.",
    icon: "filter",
    empty: { title: "Nothing filtered out", text: "Ads your filters drop are listed here for a while.", action: { label: "Open the filters", href: to("/filters") } },
    banners: [],
  },
  hidden: {
    tab: "hidden",
    title: "Hidden by rating",
    path: to("/lists/hidden"),
    lead: "Rated ads your hiding setting leaves out of To review. Nothing is deleted; acting on one takes it out of hiding.",
    icon: "eyeOff",
    empty: { title: "Nothing hidden", text: "Hiding is off, or no rated ad falls under it.", action: { label: "Hiding settings", href: to("/rating/hiding") } },
    banners: ["check"],
  },
} satisfies Record<string, ListDef>;

/** The first page of a tab or the next: the server's own paging, with the count from the status for page numbers. */
async function loadPage(tab: string, page: number, search: string | undefined): Promise<CandidatePage> {
  const only = search ? `&search=${encodeURIComponent(search)}` : "";
  return api<CandidatePage>(`/api/pipeline/candidates?tab=${encodeURIComponent(tab)}&offset=${(page - 1) * PAGE_SIZE}&limit=${PAGE_SIZE}${only}`);
}

/** A list and the ad opened from it, side by side when there is room. */
function Split(props: { list: JSX.Element; id: string | undefined; detail: (id: string) => JSX.Element; placeholder: string }) {
  return (
    <div class="split" data-detail={props.id ? "" : undefined}>
      <div class="split-list">{props.list}</div>
      <div class="split-detail">
        <Show
          when={props.id}
          keyed
          fallback={
            <div class="detail-placeholder">
              <Icon name="eye" size={28} />
              <p>{props.placeholder}</p>
            </div>
          }
        >
          {(id) => props.detail(id)}
        </Show>
      </div>
    </div>
  );
}

/** A list's address with its page and the search it is narrowed to, if any. */
function withPage(href: string, page: number, search?: string): string {
  const query = new URLSearchParams();
  if (search) query.set("search", search);
  if (page > 1) query.set("page", String(page));
  const text = query.toString();
  return text ? `${href}?${text}` : href;
}

/** The search a list is narrowed to (?search=id), when the address names a valid one. */
function searchFrom(value: string | string[] | undefined): string | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  return text && isSearchId(text) ? text : undefined;
}

export function ListScreen(props: { list: ListDef }) {
  const params = useParams();
  const [search] = useSearchParams();
  const page = () => pageFrom(search.page);
  const only = () => (props.list.tab === "filtered" ? undefined : searchFrom(search.search));
  const back = () => withPage(props.list.path, page(), only());

  return (
    <Split
      id={params.id}
      placeholder="Choose an ad to see it here."
      list={
        <>
          <PageHeader title={props.list.title} lead={props.list.lead} />
          <Banners show={props.list.banners} />
          <Show when={props.list.tab === "review"}>
            <BringInPanel />
          </Show>
          <Show when={props.list.tab !== "filtered"}>
            <SearchFilter path={props.list.path} selected={only()} />
          </Show>
          <AdList list={props.list} page={page()} search={only()} selected={params.id} />
        </>
      }
      detail={(id) => <AdDetail id={id} back={{ href: back(), label: props.list.title }} />}
    />
  );
}

/**
 * "All searches" or one of them, when the saved filters have two or more searches (or the address names one). The
 * choice goes into the address, so a narrowed list can be bookmarked and the back link returns to it.
 */
function SearchFilter(props: { path: string; selected: string | undefined }) {
  const navigate = useNavigate();
  const searches = createMemo(async () => {
    epoch();
    const answer = await api<ProfileAnswer>("/api/pipeline/profile");
    const raw = (answer.profile as { searches?: unknown } | undefined)?.searches;
    return Array.isArray(raw)
      ? raw.filter((s): s is SearchMatch => typeof s?.id === "string" && typeof s?.name === "string" && isSearchId(s.id)).map((s) => ({ id: s.id, name: s.name }))
      : [];
  });
  return (
    <Errored fallback={null}>
      <Loading fallback={null}>
        <Show when={searches().length > 1 || props.selected}>
          <label class="field inline search-filter">
            <span class="field-label">Search</span>
            <select value={props.selected ?? ""} onChange={(e) => navigate(withPage(props.path, 1, e.currentTarget.value || undefined))}>
              <option value="">All searches</option>
              <For each={searches()}>{(s) => <option value={s.id}>{s.name}</option>}</For>
              <Show when={props.selected && !searches().some((s) => s.id === props.selected)}>
                <option value={props.selected}>A search no longer in your filters</option>
              </Show>
            </select>
          </label>
        </Show>
      </Loading>
    </Errored>
  );
}

function AdList(props: { list: ListDef; page: number; search: string | undefined; selected: string | undefined }) {
  const status = useStatus();
  const data = createMemo(async () => {
    epoch();
    tick();
    return loadPage(props.list.tab, props.page, props.search);
  });
  // Without the status (loading, or it failed), or narrowed to one search, the pager goes by "more" alone.
  const pager = (total: () => number | undefined) => (
    <Pager path={props.list.path} search={props.search} page={props.page} total={props.search ? undefined : total()} more={data().more} />
  );

  return (
    <Load rows={5} label="Loading ads…">
      <Show
        when={data().items.length > 0}
        fallback={
          <Show
            when={props.page > 1}
            fallback={
              <Show
                when={!props.search}
                fallback={
                  <EmptyState icon="search" title="Nothing from this search here" action={<a class="button" href={props.list.path}>Show all searches</a>}>
                    No ad in this list was kept by this search.
                  </EmptyState>
                }
              >
                <Show
                  when={props.list.tab === "review"}
                  fallback={
                    <EmptyState icon={props.list.icon} title={props.list.empty.title} action={props.list.empty.action && <a class="button" href={props.list.empty.action.href}>{props.list.empty.action.label}</a>}>
                      {props.list.empty.text}
                    </EmptyState>
                  }
                >
                  <ReviewEmptyState />
                </Show>
              </Show>
            }
          >
            <EmptyState icon={props.list.icon} title="This page is empty" action={<a class="button" href={withPage(props.list.path, 1, props.search)}>Back to the first page</a>}>
              The list has fewer pages now.
            </EmptyState>
          </Show>
        }
      >
        <ul class="ad-list" aria-label={props.list.title}>
          <For each={data().items}>
            {(item) => <AdRow item={item} href={withPage(`${props.list.path}/${encodeURIComponent(item.id)}`, props.page, props.search)} selected={item.id === props.selected} />}
          </For>
        </ul>
        <Errored fallback={pager(() => undefined)}>
          <Loading fallback={pager(() => undefined)}>{pager(() => status().tabs[props.list.tab])}</Loading>
        </Errored>
      </Show>
    </Load>
  );
}

/** How often To review checks for newly read ads while a bring-in is under way. */
const BRING_IN_POLL_MS = 5_000;

/**
 * While ads are being brought in (or new ones read), how far it has come. The likely matches are read first; the page
 * updates itself every few seconds until the reading is done, so the list fills without a refresh.
 */
function BringInPanel() {
  const status = useStatus();
  const view = () => bringInView(status().bringIn, status().states?.pending ?? 0);
  onSettled(() => {
    const timer = setInterval(() => {
      let active = false;
      try {
        active = view()?.active ?? false;
      } catch {
        active = false;
      }

      if (active && document.visibilityState === "visible") poll();
    }, BRING_IN_POLL_MS);
    return () => clearInterval(timer);
  });

  return (
    <Errored fallback={null}>
      <Loading fallback={null}>
        <Show when={view()}>
          {(v) => (
            <section class="bring-in" aria-labelledby="bring-in-title">
              <p class="bring-in-title" id="bring-in-title" aria-live="polite">
                <Icon name="refresh" size={16} class="spin" />
                {v().title}
              </p>
              <Show when={v().of > 0}>
                <progress class="bring-in-bar" max={v().of} value={v().done} aria-label={`${v().done} of ${v().of} read`} />
              </Show>
              <p class="small">{v().line}</p>
              <Show when={v().more}>
                <p class="muted small">{v().more}</p>
              </Show>
            </section>
          )}
        </Show>
      </Loading>
    </Errored>
  );
}

/** Why To review is empty, and what to do about it. */
function ReviewEmptyState() {
  const status = useStatus();
  return (
    <Errored
      fallback={
        <EmptyState icon="inbox" title="Nothing to review">
          New ads that pass your filters show up here.
        </EmptyState>
      }
    >
      <Loading fallback={<LoadingBlock rows={2} />}>
        <Switch>
          <Match when={reviewEmpty(status()) === "no-filters"}>
            {/* The first-run notice above says what to do; this only says why the list is empty. */}
            <EmptyState icon="filter" title="Nothing here until filters are saved">
              To review lists the ads your filters keep.
            </EmptyState>
          </Match>
          <Match when={reviewEmpty(status()) === "bringing-in"}>
            <EmptyState icon="refresh" title="Bringing in ads…">
              Ads that pass your filters appear here as their texts are read; this page updates by itself.
            </EmptyState>
          </Match>
          <Match when={reviewEmpty(status()) === "nothing-in"}>
            <EmptyState icon="inbox" title={status().bringIn ? "No ads found to bring in" : "Your filters are saved, but no ads are in yet"} action={<BringInForm />}>
              <Show
                when={status().bringIn}
                fallback={<>Saved filters decide new ads as they are published. Ads published before you saved come in only when you bring them in.</>}
              >
                {(b) => (
                  <>
                    The last bring-in looked at the last {b().days} days and found no ads in your places and hours. New ads appear here as they are published, or try a
                    longer period.
                  </>
                )}
              </Show>
            </EmptyState>
          </Match>
          <Match when={reviewEmpty(status()) === "caught-up"}>
            <EmptyState
              icon="check"
              title="All caught up"
              action={
                <div class="actions center">
                  <Show when={(status().tabs.filtered ?? 0) > 0}>
                    <a class="button" href={to("/lists/filtered")}>
                      See what was filtered out
                    </a>
                  </Show>
                  <a class="button quiet" href={to("/filters/rerun")}>
                    Bring in earlier ads
                  </a>
                </div>
              }
            >
              No new ads are waiting: you have acted on every ad your filters kept. New ads that pass show up here as they are published.
            </EmptyState>
          </Match>
        </Switch>
      </Loading>
    </Errored>
  );
}

/** "Bring in ads from the last N days" in place: the saved filters decide them, and the progress shows above. */
function BringInForm() {
  const [days, setDays] = createSignal(30);
  const [busy, setBusy] = createSignal(false);
  const valid = () => Number.isInteger(days()) && days() >= 1 && days() <= MAX_DAYS;
  const go = async () => {
    if (!valid()) return;
    setBusy(true);
    try {
      const answer = await api<BringInAnswer>("/api/pipeline/profile/rerun", { days: days() });
      say(answer.added + answer.changed > 0 ? `Bringing in ${answer.added} ads from the last ${days()} days.` : `No ads from the last ${days()} days to bring in.`);
      reloadForms();
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="bring-in-form">
      <label class="field inline">
        <span class="field-label">Days</span>
        <input type="number" inputmode="numeric" min="1" max={MAX_DAYS} value={days()} onInput={(e) => setDays(Number.parseInt(e.currentTarget.value, 10))} />
      </label>
      <button type="button" class="button primary" disabled={!valid() || busy()} onClick={go}>
        <Icon name="refresh" size={16} />
        {busy() ? "Bringing in…" : `Bring in ads from the last ${valid() ? days() : "…"} days`}
      </button>
    </div>
  );
}

function Pager(props: { path: string; search?: string; page: number; total: number | undefined; more: boolean }) {
  const count = () => (props.total !== undefined ? Math.max(1, Math.ceil(props.total / PAGE_SIZE)) : props.page + (props.more ? 1 : 0));
  return (
    <Show when={count() > 1}>
      <div class="pager-row">
        <Show when={props.total !== undefined}>
          <p class="muted small">
            {props.total === 1 ? "1 ad" : `${props.total?.toLocaleString("sv-SE")} ads`} · page {props.page} of {count()}
          </p>
        </Show>
        <Pagination aria-label="Pages" page={props.page} pageCount={count()} siblings={1} boundaries={1} getHref={(p) => withPage(props.path, p, props.search)} class="pager">
          <PaginationList class="pager-list">
            {({ items }) => (
              <>
                <PaginationItem>
                  <PaginationPrevious class="pager-step" aria-label="Previous page">
                    <Icon name="chevronLeft" size={16} />
                    <span class="pager-step-text">Previous</span>
                  </PaginationPrevious>
                </PaginationItem>
                <For each={items}>
                  {(item) => (
                    <PaginationItem class="pager-number">
                      {typeof item === "number" ? <PaginationLink page={item} class="pager-link" /> : <PaginationEllipsis class="pager-gap" />}
                    </PaginationItem>
                  )}
                </For>
                <PaginationItem>
                  <PaginationNext class="pager-step" aria-label="Next page">
                    <span class="pager-step-text">Next</span>
                    <Icon name="chevronRight" size={16} />
                  </PaginationNext>
                </PaginationItem>
              </>
            )}
          </PaginationList>
        </Pagination>
      </div>
    </Show>
  );
}

const OPEN_STATES = ["new", "triaging", "shortlisted", "approved", "generating", "ready"];

export function AdRow(props: { item: CandidateItem; href: string; selected?: boolean; actions?: JSX.Element }) {
  const [busy, setBusy] = createSignal(false);
  const deadline = () => (OPEN_STATES.includes(props.item.state) ? deadlineText(props.item.deadlineUtc, now()) : null);
  const quick = () => actionsFor(props.item).filter((a) => a !== "undo" && a !== "keep" && a !== "retry").slice(0, 2);
  const papers = () => {
    const i = props.item;
    if (i.docStatus === "failed") return { text: `Papers failed${i.docNote ? `: ${i.docNote}` : ""}`, tone: "danger" };
    if (i.docStatus === "ready") return { text: `Papers in “${i.docFolder ?? ""}”`, tone: "ok" };
    if (i.redoNote && (i.state === "approved" || i.state === "generating")) return { text: `Sent back: ${i.redoNote}`, tone: "" };
    return null;
  };
  const meta = () => [props.item.employer, props.item.place, props.item.worktime].filter(Boolean).join(" · ");

  return (
    <li class="ad-row" data-state={props.item.state} data-selected={props.selected ? "" : undefined}>
      <a class="ad-row-link" href={props.href} aria-current={props.selected ? "page" : undefined}>
        <span class="ad-row-top">
          {/* English when chosen and translated; the original is the tooltip. */}
          <span class="ad-title" lang={shownTitle(props.item, adLanguage()).lang} title={shownTitle(props.item, adLanguage()).original}>
            {shownTitle(props.item, adLanguage()).text}
          </span>
          <span class="ad-when">{whenText(props.item.publishedUtc, now())}</span>
        </span>
        <Show when={meta()}>
          <span class="ad-meta">{meta()}</span>
        </Show>
        <span class="badges">
          <Show when={ratingText(props.item)}>
            {(text) => (
              <span class="badge" data-verdict={props.item.rating}>
                {text()}
              </span>
            )}
          </Show>
          <Show when={deadline()}>{(d) => <span class={d().urgent ? "badge urgent" : "badge"}>{d().text}</span>}</Show>
          <Show when={props.item.unpublished}>
            <span class="badge">No longer published</span>
          </Show>
          <Show when={props.item.state !== "new" && props.item.state !== "shortlisted"}>
            <span class="badge plain">{stateLabel(props.item.state)}</span>
          </Show>
          <SearchBadges matched={props.item.matchedSearches} />
        </span>
        <Show when={props.item.ratingReason ?? props.item.decisionReason}>{(text) => <span class="ad-reason">{text()}</span>}</Show>
        <Show when={papers()}>{(p) => <span class={`ad-reason ${p().tone}`}>{p().text}</span>}</Show>
      </a>
      <Show
        when={props.actions}
        fallback={
          <Show when={quick().length > 0}>
            <div class="ad-row-actions">
              <For each={quick()}>
                {(action, index) => (
                  <button
                    type="button"
                    class={index() === 0 ? "button small primary" : "button small"}
                    disabled={busy()}
                    onClick={async () => {
                      setBusy(true);
                      await runAction(props.item, action);
                      setBusy(false);
                    }}
                  >
                    {actionLabel(action)}
                  </button>
                )}
              </For>
            </div>
          </Show>
        }
      >
        <div class="ad-row-actions">{props.actions}</div>
      </Show>
    </li>
  );
}

export function CheckScreen() {
  const params = useParams();
  const path = to("/lists/check");
  const check = createMemo(async () => {
    epoch();
    return api<Check>("/api/pipeline/check");
  });

  const label = async (id: string, value: "hide_ok" | "should_show") => {
    if (await act(id, "check", { label: value })) say(value === "hide_ok" ? "Noted: right to hide." : "Noted: back in To review.");
  };

  return (
    <Split
      id={params.id}
      placeholder="Open a hidden ad to read it before you answer."
      list={
        <>
          <PageHeader
            title="Weekly check"
            lead="A few hidden ads, the same all week. Say whether hiding them was right: the answers go into the data set and tune the rating."
          />
          <Load rows={4}>
            <p class="muted small list-meta">
              {check().hidden} hidden now · last check {ageText(check().lastCheckUtc, now())}
            </p>
            <Show
              when={check().items.length > 0}
              fallback={
                <EmptyState icon="check" title="All answered for this week">
                  A new set comes next week, while ads are being hidden.
                </EmptyState>
              }
            >
              <ul class="ad-list" aria-label="Hidden ads to check">
                <For each={check().items}>
                  {(item) => (
                    <AdRow
                      item={item}
                      href={`${path}/${encodeURIComponent(item.id)}`}
                      selected={item.id === params.id}
                      actions={
                        <>
                          <button type="button" class="button small" aria-pressed={item.checkLabel === "hide_ok" ? "true" : "false"} onClick={() => label(item.id, "hide_ok")}>
                            Right to hide
                          </button>
                          <button
                            type="button"
                            class="button small"
                            aria-pressed={item.checkLabel === "should_show" ? "true" : "false"}
                            onClick={() => label(item.id, "should_show")}
                          >
                            Should have shown
                          </button>
                        </>
                      }
                    />
                  )}
                </For>
              </ul>
            </Show>
          </Load>
        </>
      }
      detail={(id) => <AdDetail id={id} fromCheck back={{ href: path, label: "Weekly check" }} />}
    />
  );
}

export function NoReplyScreen() {
  const params = useParams();
  const path = to("/lists/no-reply");
  const followUps = createMemo(async () => {
    epoch();
    return api<FollowUps>("/api/pipeline/followups");
  });

  const noReply = async (id: string) => {
    try {
      await api(`/api/pipeline/candidates/${encodeURIComponent(id)}/events`, { kind: "no_reply", date: todayIso(Date.now()) });
      say("“No reply” recorded.");
      reload();
    } catch (error) {
      failed(error);
    }
  };

  return (
    <Split
      id={params.id}
      placeholder="Open an application to record what did happen."
      list={
        <>
          <PageHeader title="No reply yet" lead="Applications with no answer recorded for a while. Nothing is recorded by itself: confirm “no reply” where it is still true." />
          <Load rows={3}>
            <p class="muted small list-meta">Applied {followUps().weeks} weeks ago or more.</p>
            <Show
              when={followUps().items.length > 0}
              fallback={
                <EmptyState icon="mail" title="Nothing to follow up">
                  Applications show up here when they have had no answer for {followUps().weeks} weeks.
                </EmptyState>
              }
            >
              <ul class="ad-list" aria-label="Applications without an answer">
                <For each={followUps().items}>
                  {(f) => (
                    <li class="ad-row" data-selected={f.id === params.id ? "" : undefined}>
                      <a class="ad-row-link" href={`${path}/${encodeURIComponent(f.id)}`}>
                        <span class="ad-title">{f.headline}</span>
                        <span class="ad-meta">{[f.employer, `applied ${dateText(f.applied)}`].filter(Boolean).join(" · ")}</span>
                      </a>
                      <div class="ad-row-actions">
                        <button type="button" class="button small primary" onClick={() => noReply(f.id)}>
                          No reply
                        </button>
                      </div>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Load>
        </>
      }
      detail={(id) => <AdDetail id={id} back={{ href: path, label: "No reply yet" }} />}
    />
  );
}

/** An ad on its own, at /app/ad/<id>, for links from places that are not a list. */
export function AdScreen() {
  const params = useParams();
  return (
    <div class="single">
      <Show when={params.id} keyed>
        {(id) => <AdDetail id={id} back={{ href: to("/review"), label: "To review" }} />}
      </Show>
    </div>
  );
}
