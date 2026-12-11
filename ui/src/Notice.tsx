import { Show } from "solid-js";
import { Icon } from "./Icon";
import { act, notice, say, setNotice } from "./state";

/** The notice at the bottom of the screen: what just happened, with Undo where it can be undone. */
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
            <Icon name="close" size={18} />
          </button>
        </div>
      )}
    </Show>
  );
}
