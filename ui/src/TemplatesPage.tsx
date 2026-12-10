// Filters → Templates: example rules for common jobs. Using one loads it into the draft as unsaved changes, so the
// usual Preview → Save applies; "Try it" previews it with the person's places and hours without loading it.
import { useNavigate } from "@solidjs/router";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger,
} from "@ui-sdk/solid/alert-dialog";
import { For, Show, createSignal } from "solid-js";
import { api } from "./api";
import { helpHref } from "./Help";
import { Icon } from "./Icon";
import { profileProblems } from "./logic";
import { to } from "./nav";
import { Callout, PageHeader } from "./Page";
import { previewDays, setPreview, useRules } from "./rules";
import { failed, say } from "./state";
import { TEMPLATES, TEMPLATE_GROUPS, applyTemplate, hasOwnWordOrOccupationRules, templateSummary, type FilterTemplate, type TemplateMode } from "./templates";
import type { Preview } from "./types";

export function TemplatesPage() {
  return (
    <>
      <PageHeader
        title="Templates"
        back={{ href: to("/filters"), label: "Filters" }}
        lead="Example rules for common jobs. Use one as a starting point and adapt it: they are examples, not finished filters."
        actions={
          <a class="button small quiet" href={helpHref("change")}>
            <Icon name="help" size={16} />
            How filters work
          </a>
        }
      />
      <Callout tone="info" title="What a template changes">
        A template sets occupations and title or text words. It never changes your places, working hours, employers, requirements or reposts. Using
        one loads it as unsaved changes: preview it, adjust it, and save it as usual. Each card says what the template leaves out.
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
    </>
  );
}

function TemplateCard(props: { template: FilterTemplate }) {
  const rules = useRules();
  const navigate = useNavigate();
  const [trial, setTrial] = createSignal<{ days: number; result: Preview } | undefined>();
  const [trying, setTrying] = createSignal(false);
  const headingId = () => `template-${props.template.id}`;
  const asked = () => hasOwnWordOrOccupationRules(rules.current());

  const use = (mode: TemplateMode) => {
    rules.replace(applyTemplate(rules.current(), props.template, mode));
    setPreview(undefined);
    say(`“${props.template.name}” loaded as unsaved changes. Preview, adjust and save to use it.`);
    navigate(to("/filters/preview"));
  };

  const tryIt = async () => {
    const profile = applyTemplate(rules.current(), props.template, "replace");
    if (profileProblems(profile).length > 0) {
      say("Choose places and working hours first: a template is tried with yours.", { error: true });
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
    <li class="template-card" aria-labelledby={headingId()}>
      <h3 id={headingId()}>{props.template.name}</h3>
      <p>{props.template.keeps}</p>
      <ul class="template-rules" aria-label="Its rules">
        <For each={templateSummary(props.template)}>{(line) => <li>{line}</li>}</For>
      </ul>
      <p class="muted small">
        <strong>Leaves out:</strong> {props.template.leavesOut}
      </p>
      <Show when={trial()}>
        {(t) => (
          <p class="template-trial" role="status">
            <Show
              when={t().result.evaluated > 0}
              fallback={
                <>
                  There are no ads from the last {t().days} days to try it on yet. Ads are brought in once filters are saved; a re-run brings in earlier
                  ones.
                </>
              }
            >
              With your places and hours it would keep <strong>{t().result.kept}</strong> of the {t().result.evaluated} ads of the last {t().days}{" "}
              days.
            </Show>
            <Show when={t().result.awaitingDetails > 0}> {t().result.awaitingDetails} more are still waiting for their details.</Show>
          </p>
        )}
      </Show>
      <div class="actions">
        <Show
          when={asked()}
          fallback={
            <button type="button" class="button primary small" onClick={() => use("replace")}>
              Use this template
            </button>
          }
        >
          <AlertDialog>
            <AlertDialogTrigger class="button primary small">Use this template…</AlertDialogTrigger>
            <AlertDialogBackdrop class="dialog-backdrop" />
            <AlertDialogContent class="dialog">
              <AlertDialogTitle class="dialog-title">You already have word or occupation rules</AlertDialogTitle>
              <AlertDialogDescription>
                Replace them with “{props.template.name}”, or add its occupations and words to yours? Places, hours and your other rules stay as they
                are either way.
              </AlertDialogDescription>
              <div class="dialog-actions">
                <AlertDialogClose class="button">Cancel</AlertDialogClose>
                <AlertDialogClose class="button" action={() => use("add")}>
                  Add to them
                </AlertDialogClose>
                <AlertDialogClose class="button primary" action={() => use("replace")}>
                  Replace them
                </AlertDialogClose>
              </div>
            </AlertDialogContent>
          </AlertDialog>
        </Show>
        <button type="button" class="button small quiet" disabled={trying()} onClick={tryIt}>
          <Icon name="eye" size={16} />
          {trying() ? "Trying…" : "Try it"}
        </button>
      </div>
    </li>
  );
}
