// The pages of a menu section (Lists, Rating, Settings) as a list of links, and the page for an unknown address.
import { useNavigate } from "@solidjs/router";
import { For, Show, onSettled } from "solid-js";
import { Icon } from "./Icon";
import { NAV, isGroup, to } from "./nav";
import { EmptyState, PageHeader } from "./Page";

export function SectionPage(props: { id: string }) {
  const group = () => NAV.filter(isGroup).find((g) => g.id === props.id)!;
  return (
    <>
      <PageHeader title={group().label} lead={group().hint} />
      <ul class="rule-list" aria-label={group().label}>
        <For each={group().items.filter((i) => i.href !== group().href)}>
          {(item) => (
            <li>
              <a class="rule-row" href={item.href}>
                <span class="rule-text">
                  <span class="rule-label">{item.label}</span>
                  <Show when={item.hint}>
                    <span class="rule-summary">{item.hint}</span>
                  </Show>
                </span>
                <Icon name="chevronRight" class="rule-chevron" />
              </a>
            </li>
          )}
        </For>
      </ul>
    </>
  );
}

export function NotFoundPage() {
  return (
    <EmptyState
      icon="search"
      title="No page at this address"
      action={
        <a class="button primary" href={to("/review")}>
          Go to To review
        </a>
      }
    >
      The link may be old, or mistyped. Everything is in the menu.
    </EmptyState>
  );
}

/** /app/ itself: To review is the start page. */
export function StartPage() {
  const navigate = useNavigate();
  onSettled(() => navigate(to("/review"), { replace: true }));
  return null;
}
