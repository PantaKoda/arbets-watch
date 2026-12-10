// Building blocks every screen uses, so pages share one look: a header, sections, empty, loading and error states.
import type { JSX } from "@solidjs/web";
import { Errored, For, Loading, Show } from "solid-js";
import { describe } from "./api";
import { Icon, type IconName } from "./Icon";
import { reload } from "./state";

export function PageHeader(props: { title: string; lead?: JSX.Element; back?: { href: string; label: string }; actions?: JSX.Element }) {
  return (
    <header class="page-header">
      <Show when={props.back}>
        {(back) => (
          <a class="back-link" href={back().href}>
            <Icon name="arrowLeft" size={16} />
            {back().label}
          </a>
        )}
      </Show>
      <div class="page-title-row">
        <h1>{props.title}</h1>
        <Show when={props.actions}>
          <div class="page-actions">{props.actions}</div>
        </Show>
      </div>
      <Show when={props.lead}>
        <p class="lead">{props.lead}</p>
      </Show>
    </header>
  );
}

export function Section(props: { title?: string; description?: JSX.Element; children: JSX.Element; class?: string; id?: string }) {
  return (
    <section class={props.class ? `panel ${props.class}` : "panel"} id={props.id}>
      <Show when={props.title}>
        <h2 class="panel-title">{props.title}</h2>
      </Show>
      <Show when={props.description}>
        <p class="panel-description">{props.description}</p>
      </Show>
      {props.children}
    </section>
  );
}

export function EmptyState(props: { icon: IconName; title: string; children?: JSX.Element; action?: JSX.Element }) {
  return (
    <div class="empty">
      <span class="empty-icon">
        <Icon name={props.icon} size={28} />
      </span>
      <p class="empty-title">{props.title}</p>
      <Show when={props.children}>
        <p class="empty-text">{props.children}</p>
      </Show>
      <Show when={props.action}>{props.action}</Show>
    </div>
  );
}

export function LoadingBlock(props: { label?: string; rows?: number }) {
  return (
    <div class="skeleton" role="status" aria-live="polite">
      <span class="visually-hidden">{props.label ?? "Loading…"}</span>
      <For each={Array.from({ length: props.rows ?? 3 }, (_, i) => i)}>{() => <div class="skeleton-row" aria-hidden="true" />}</For>
    </div>
  );
}

export function ErrorBlock(props: { error: unknown }) {
  return (
    <div class="callout danger" role="alert">
      <Icon name="alert" />
      <div>
        <p class="callout-title">This could not be loaded</p>
        <p>{describe(props.error)}</p>
        <button type="button" class="button small" onClick={() => reload()}>
          <Icon name="refresh" size={16} />
          Try again
        </button>
      </div>
    </div>
  );
}

/** Loads server data with one consistent loading and error look. */
export function Load(props: { children: JSX.Element; rows?: number; label?: string }) {
  return (
    <Errored fallback={(error) => <ErrorBlock error={error()} />}>
      <Loading fallback={<LoadingBlock rows={props.rows} label={props.label} />}>{props.children}</Loading>
    </Errored>
  );
}

export function Callout(props: { tone?: "info" | "warn" | "danger" | "ok"; title?: string; children: JSX.Element; icon?: IconName; action?: JSX.Element }) {
  const tone = () => props.tone ?? "info";
  const icon = (): IconName => props.icon ?? (tone() === "info" ? "info" : tone() === "ok" ? "check" : "alert");
  return (
    <div class={`callout ${tone()}`}>
      <Icon name={icon()} />
      <div class="callout-body">
        <Show when={props.title}>
          <p class="callout-title">{props.title}</p>
        </Show>
        <div>{props.children}</div>
        <Show when={props.action}>
          <div class="callout-action">{props.action}</div>
        </Show>
      </div>
    </div>
  );
}

/** Label/value rows. Values are text. */
export function Facts(props: { rows: readonly (readonly [string, JSX.Element])[] }) {
  return (
    <dl class="facts">
      <For each={props.rows}>
        {(row) => (
          <div class="fact">
            <dt>{row[0]}</dt>
            <dd>{row[1]}</dd>
          </div>
        )}
      </For>
    </dl>
  );
}
