// Filters → Templates: example job searches. Tick one or several and add them together: each becomes a search of its
// own beside the person's others, loaded into the draft as unsaved changes, so the usual Preview → Save applies.
// "Try it" previews one template as the only search, with the person's shared rules, without loading anything.
import { useNavigate } from "@solidjs/router";
import { For, Show, createSignal } from "solid-js";
import { ApiError, api } from "./api";
import { helpHref } from "./Help";
import { Icon } from "./Icon";
import { MAX_SEARCHES, profileProblems } from "./logic";
import { to } from "./nav";
import { Callout, PageHeader } from "./Page";
import { draftSaved, previewDays, setPreview, setTemplatesChosen, templatesChosen, useRules } from "./rules";
import { failed, reloadForms, say } from "./state";
import { TEMPLATES, TEMPLATE_GROUPS, addTemplates, templateSummary, tryTemplate, type FilterTemplate } from "./templates";
import type { BringInAnswer, Preview } from "./types";

export function TemplatesPage() {
  const rules = useRules();
  const navigate = useNavigate();
  const [saving, setSaving] = createSignal(false);
  const chosen = () => TEMPLATES.filter((t) => templatesChosen().has(t.id));
  const room = () => MAX_SEARCHES - rules.current().searches.length;

  const add = () => {
    const picked = chosen();
    if (picked.length === 0) return;
    const { profile, added } = addTemplates(rules.current(), picked);
    if (added === 0) {
      say(`You already have ${MAX_SEARCHES} searches, the most there can be. Remove one first.`, { error: true });
      return;
    }
    rules.replace(profile);
    setPreview(undefined);
    setTemplatesChosen(new Set<string>());
    const names = picked.slice(0, added).map((t) => `“${t.name}”`).join(", ");
    const skipped = picked.length - added;
    say(
      `${added === 1 ? `${names} added as a search` : `${names} added as ${added} searches`}, as unsaved changes. Preview, adjust and save to use them.` +
        (skipped > 0 ? ` ${skipped} not added: at most ${MAX_SEARCHES} searches.` : ""),
    );
    navigate(to("/filters/preview"));
  };

  const addAndSave = async () => {
    const picked = chosen();
    if (picked.length === 0 || saving()) return;
    const { profile, added } = addTemplates(rules.current(), picked);
    if (added === 0) {
      say(`You already have ${MAX_SEARCHES} searches, the most there can be. Remove one first.`, { error: true });
      return;
    }
    if (profileProblems(profile).length > 0) {
      rules.replace(profile);
      setTemplatesChosen(new Set<string>());
      say("Fix your shared rules (places or working hours) before saving.", { error: true });
      navigate(to("/filters"));
      return;
    }
    setSaving(true);
    try {
      const days = previewDays();
      const answer = await api<{ version: number; bringIn?: BringInAnswer }>("/api/pipeline/profile", {
        profile,
        baseVersion: rules.version(),
        bringInDays: days,
      });
      draftSaved();
      setTemplatesChosen(new Set<string>());
      reloadForms();
      const names = picked.slice(0, added).map((t) => `“${t.name}”`).join(", ");
      const b = answer.bringIn;
      say(
        b && b.added + b.changed > 0
          ? `Added ${names} and saved (v${answer.version}). Bringing in ads from the last ${days} days.`
          : `Added ${names} and saved (v${answer.version}).`,
      );
      navigate(to("/review"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) say(error.message, { error: true });
      else failed(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Templates"
        back={{ href: to("/filters"), label: "Filters" }}
        lead="Example job searches. Tick the ones you want, for different kinds of job if you like, and add them together; then adapt them. They are examples, not finished filters."
        actions={
          <a class="button small quiet" href={helpHref("change")}>
            <Icon name="help" size={16} />
            How filters work
          </a>
        }
      />
      <Callout tone="info" title="What a template changes">
        Each template you add becomes a search of its own, next to the searches you already have: an ad is kept when it passes your shared rules and any
        one search. A template never changes your places, working hours, employers, requirements or reposts, which apply to every search. Adding loads them
        as unsaved changes: preview, adjust and save as usual. Each card says what the template leaves out.
      </Callout>
      <For each={TEMPLATE_GROUPS}>
        {(group) => (
          <section class="template-group" aria-labelledby={`templates-${group.id}`}>
            <h2 id={`templates-${group.id}`}>{group.label}</h2>
            <ul class="template-grid">
              <For each={TEMPLATES.filter((t) => t.group === group.id)}>{(t) => <TemplateCard template={t} />}</For>
            </ul>
          </section>
        )}
      </For>
      <Show when={chosen().length > 0}>
        <div class="unsaved-bar choose-bar" role="region" aria-label="Chosen templates">
          <div class="container unsaved-inner">
            <p>
              <strong>{chosen().length === 1 ? "1 template chosen" : `${chosen().length} templates chosen`}</strong>
              <span class="muted">
                {" "}
                · {chosen().length > room() ? `Room for ${Math.max(room(), 0)} more searches (at most ${MAX_SEARCHES}).` : "Each is added as its own search."}
              </span>
            </p>
            <div class="actions">
              <button type="button" class="button quiet" disabled={saving()} onClick={() => setTemplatesChosen(new Set<string>())}>
                Clear
              </button>
              <button type="button" class="button" disabled={saving()} onClick={add}>
                <Icon name="plus" size={16} />
                {chosen().length === 1 ? "Add as a search" : `Add ${chosen().length} as searches`}
              </button>
              <button type="button" class="button primary" disabled={saving()} onClick={addAndSave}>
                <Icon name="check" size={16} />
                {saving() ? "Saving…" : "Add and show ads"}
              </button>
            </div>
          </div>
        </div>
      </Show>
    </>
  );
}

function TemplateCard(props: { template: FilterTemplate }) {
  const rules = useRules();
  const [trial, setTrial] = createSignal<{ days: number; result: Preview } | undefined>();
  const [trying, setTrying] = createSignal(false);
  const headingId = () => `template-${props.template.id}`;
  const picked = () => templatesChosen().has(props.template.id);
  const have = () => rules.current().searches.some((s) => s.name.toLocaleLowerCase("sv-SE") === props.template.search.name.toLocaleLowerCase("sv-SE"));

  const pick = (on: boolean) =>
    setTemplatesChosen((s) => {
      const next = new Set(s);
      if (on) next.add(props.template.id);
      else next.delete(props.template.id);
      return next;
    });

  const tryIt = async () => {
    const profile = tryTemplate(rules.current(), props.template);
    if (profileProblems(profile).length > 0) {
      say("Fix your shared rules first (places, working hours): a template is tried with them.", { error: true });
      return;
    }
    setTrying(true);
    try {
      const days = previewDays();
      setTrial({ days, result: await api<Preview>("/api/pipeline/profile/preview", { profile, days }) });
    } catch (error) {
      failed(error);
    } finally {
      setTrying(false);
    }
  };

  return (
    <li class="template-card" aria-labelledby={headingId()} data-picked={picked() ? "" : undefined}>
      <div class="template-head">
        <h3 id={headingId()}>{props.template.name}</h3>
        <label class="check template-pick">
          <input type="checkbox" checked={picked()} onChange={(e) => pick(e.currentTarget.checked)} aria-label={`Choose ${props.template.name}`} />
          <span aria-hidden="true">Choose</span>
        </label>
      </div>
      <p>{props.template.keeps}</p>
      <ul class="template-rules" aria-label="Its rules">
        <For each={templateSummary(props.template)}>{(line) => <li>{line}</li>}</For>
      </ul>
      <p class="muted small">
        <strong>Leaves out:</strong> {props.template.leavesOut}
      </p>
      <Show when={have()}>
        <p class="muted small">You have a search with this name; adding it again adds a numbered copy.</p>
      </Show>
      <Show when={trial()}>{(t) => <TrialLine days={t().days} result={t().result} />}</Show>
      <div class="actions">
        <button type="button" class="button small quiet" disabled={trying()} onClick={tryIt}>
          <Icon name="eye" size={16} />
          {trying() ? "Trying…" : "Try it"}
        </button>
      </div>
    </li>
  );
}

/** What Try it found: this one search with the person's shared rules, over every ad of the period. */
function TrialLine(props: { days: number; result: Preview }) {
  const total = () => props.result.total;
  const sure = () => total().kept - total().unsure;
  return (
    <p class="template-trial" role="status">
      <Show
        when={total().ads > 0}
        fallback={<>There are no ads from the last {props.days} days to try it on yet. Ads come in as the server follows Platsbanken.</>}
      >
        On its own, with your shared rules, it would keep{" "}
        <strong>{total().unsure > 0 ? `${sure()} to ${total().kept}` : total().kept}</strong> of the {total().ads.toLocaleString("sv-SE")} ads of the
        last {props.days} days.
        <Show when={total().unsure > 0}> The range is there because some ads' details aren't known yet.</Show>
      </Show>
    </p>
  );
}
