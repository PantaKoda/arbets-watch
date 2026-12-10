import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/solid/tabs";
import { Errored, Loading, Show, createMemo, createSignal, onSettled } from "solid-js";
import { AdList } from "./AdList";
import { api, describe } from "./api";
import { ageText, bytesText } from "./logic";
import { More } from "./More";
import { NoticeBar } from "./Notice";
import { Sheets } from "./Sheets";
import { epoch, poll, reload, setSheet, sheet, tick } from "./state";
import type { Status } from "./types";

const STATUS_POLL_MS = 60_000;

const lists = [
  { value: "hidden", label: "Hidden" },
  { value: "rejected", label: "Skipped" },
  { value: "filtered", label: "Filtered out" },
] as const;

export function App() {
  const [now, setNow] = createSignal(Date.now());
  const status = createMemo(async () => {
    epoch();
    tick();
    return api<Status>("/api/pipeline/status");
  });

  onSettled(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        setNow(Date.now());
        poll();
      }
    }, STATUS_POLL_MS);
    return () => clearInterval(timer);
  });

  const count = (tab: string) => {
    const n = status().tabs[tab] ?? 0;
    return n > 0 ? String(n) : "";
  };

  return (
    <div class="shell">
      <header class="top">
        <div class="top-line">
          <h1>ArbetsWatch</h1>
          <button
            type="button"
            class="icon-button"
            aria-label="Reload"
            onClick={() => {
              setNow(Date.now());
              reload();
            }}
          >
            ↻
          </button>
        </div>
        <Errored fallback={(error) => <p class="status-line warn">{describe(error())}</p>}>
          <Loading fallback={<p class="status-line">Connecting…</p>}>
            <p class="status-line">
              Ads refreshed {ageText(status().lastRefreshUtc, now())} · PC seen {ageText(status().pcLastSeenUtc, now())}
            </p>
            <Show when={status().lowDisk}>
              <p class="banner warn">
                Free disk space is low ({bytesText(status().freeBytes)}). New ads are not taken in until there is room: open More, then Storage.
              </p>
            </Show>
            <Show when={status().profileVersion === 0}>
              <p class="banner">No rules saved yet. Open More, then Rules: choose places and save. Ads arriving after that show up here.</p>
            </Show>
            <Show when={status().followUps > 0}>
              <button type="button" class="banner action" onClick={() => setSheet({ kind: "followups" })}>
                {status().followUps === 1 ? "1 application has" : `${status().followUps} applications have`} had no answer for a while. Record “no reply”?
              </button>
            </Show>
            <Show when={status().checkDue}>
              <button type="button" class="banner action" onClick={() => setSheet({ kind: "check" })}>
                Weekly check: were the hidden ads right to hide?
              </button>
            </Show>
          </Loading>
        </Errored>
      </header>

      <Tabs defaultValue="review" class="main">
        <TabsPanel value="review" class="panel">
          <AdList tab="review" />
        </TabsPanel>
        <TabsPanel value="progress" class="panel">
          <AdList tab="progress" />
        </TabsPanel>
        <TabsPanel value="applied" class="panel">
          <AdList tab="applied" />
        </TabsPanel>
        <TabsPanel value="lists" class="panel">
          <Tabs defaultValue="hidden">
            <TabsList aria-label="Other lists" class="subtabs">
              {lists.map((l) => (
                <TabsTab value={l.value} class="subtab">
                  {l.label}
                </TabsTab>
              ))}
            </TabsList>
            {lists.map((l) => (
              <TabsPanel value={l.value}>
                <AdList tab={l.value} />
              </TabsPanel>
            ))}
          </Tabs>
        </TabsPanel>
        <TabsPanel value="more" class="panel">
          <More />
        </TabsPanel>

        <TabsList aria-label="Sections" class="tabbar">
          <TabsTab value="review" class="tab">
            <span>Review</span>
            <Errored fallback="">
              <Loading fallback="">
                <span class="count">{count("review")}</span>
              </Loading>
            </Errored>
          </TabsTab>
          <TabsTab value="progress" class="tab">
            <span>Papers</span>
            <Errored fallback="">
              <Loading fallback="">
                <span class="count">{count("progress")}</span>
              </Loading>
            </Errored>
          </TabsTab>
          <TabsTab value="applied" class="tab">
            <span>Applied</span>
            <span class="count" />
          </TabsTab>
          <TabsTab value="lists" class="tab">
            <span>Lists</span>
            <span class="count" />
          </TabsTab>
          <TabsTab value="more" class="tab">
            <span>More</span>
            <span class="count" />
          </TabsTab>
        </TabsList>
      </Tabs>

      <Sheets />

      <Show when={sheet() === undefined}>
        <NoticeBar />
      </Show>
    </div>
  );
}
