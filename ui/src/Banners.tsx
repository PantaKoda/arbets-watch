// Notes from the status that ask for something, each shown only on the pages where it is useful.
import { Errored, Loading, Show } from "solid-js";
import { Callout } from "./Page";
import { helpHref } from "./Help";
import { bytesText } from "./logic";
import { to } from "./nav";
import { useStatus } from "./Shell";

export type BannerKind = "disk" | "rules" | "followups" | "check";

export function Banners(props: { show: readonly BannerKind[] }) {
  const status = useStatus();
  const has = (kind: BannerKind) => props.show.includes(kind);
  return (
    <Errored fallback="">
      <Loading fallback="">
        <div class="banners">
          <Show when={has("disk") && status().lowDisk}>
            <Callout
              tone="danger"
              title="The server's disk is nearly full"
              action={
                <a class="button small" href={to("/settings/storage")}>
                  Open Storage
                </a>
              }
            >
              {bytesText(status().freeBytes)} free. New ads are not taken in until there is room.
            </Callout>
          </Show>
          <Show when={has("rules") && status().profileVersion === 0}>
            <Callout
              tone="warn"
              title="No filters saved yet"
              action={
                <>
                  <a class="button small primary" href={to("/filters/places")}>
                    Set up filters
                  </a>
                  <a class="button small quiet" href={to("/filters/templates")}>
                    Start from a template
                  </a>
                  <a class="button small quiet" href={helpHref("filters")}>
                    How filters work
                  </a>
                </>
              }
            >
              No ads come in until filters are saved. Choose places and the kinds of job, preview, and save: saving brings in the ads of the last few days, and new ones follow.
            </Callout>
          </Show>
          <Show when={has("followups") && status().followUps > 0}>
            <Callout
              tone="info"
              title={status().followUps === 1 ? "1 application has had no answer for a while" : `${status().followUps} applications have had no answer for a while`}
              action={
                <a class="button small" href={to("/lists/no-reply")}>
                  Review them
                </a>
              }
            >
              Nothing is recorded by itself: confirm “no reply” where it is still true.
            </Callout>
          </Show>
          <Show when={has("check") && status().checkDue}>
            <Callout
              tone="info"
              title="Weekly check"
              icon="eyeOff"
              action={
                <a class="button small" href={to("/lists/check")}>
                  Start the check
                </a>
              }
            >
              Were the hidden ads right to hide? A few answers tune the rating.
            </Callout>
          </Show>
        </div>
      </Loading>
    </Errored>
  );
}
