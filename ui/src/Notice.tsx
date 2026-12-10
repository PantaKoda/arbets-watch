import { Show } from "solid-js";
import { act, notice, say, setNotice } from "./state";

/** The notice at the bottom. An open sheet shows its own copy, since the sheet sits in the top layer above the page. */
export function NoticeBar() {
  return (
    <Show when={notice()}>
      {(n) => (
        <div class={n().error ? "notice error" : "notice"} role="status">
          <span class="notice-text">{n().text}</span>
          <Show when={n().undoId}>
            {(id) => (
              <button
                type="button"
                class="link-button"
                onClick={async () => {
                  const target = id();
                  setNotice(undefined);
                  if (await act(target, "undo")) say("Undone.");
                }}
              >
                Undo
              </button>
            )}
          </Show>
          <button type="button" class="icon-button" aria-label="Dismiss" onClick={() => setNotice(undefined)}>
            ×
          </button>
        </div>
      )}
    </Show>
  );
}
