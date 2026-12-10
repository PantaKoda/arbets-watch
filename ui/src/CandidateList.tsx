import { Errored, For, Loading, Show, createMemo } from "solid-js";
import { api } from "./api";
import type { CandidateItem, CandidatePage } from "./types";

export function CandidateList(props: { tab: string; onOpen: (item: CandidateItem) => void }) {
  const page = createMemo(async () => {
    const tab = props.tab;
    return api<CandidatePage>(`/api/pipeline/candidates?tab=${encodeURIComponent(tab)}&limit=100`);
  });

  return (
    <Errored fallback={(error) => <p class="note error">{describe(error())}</p>}>
      <Loading fallback={<p class="note">Loading…</p>}>
        <Show when={page().items.length > 0} fallback={<p class="note">Nothing here.</p>}>
          <ul class="list">
            <For each={page().items}>
              {(item) => (
                <li>
                  <button type="button" class="row" onClick={() => props.onOpen(item)}>
                    <span class="title">{item.headline ?? "(no title)"}</span>
                    <span class="meta">
                      {[item.employer, item.place].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Loading>
    </Errored>
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
