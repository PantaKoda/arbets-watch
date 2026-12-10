import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/solid/tabs";
import { createSignal } from "solid-js";
import { AdDialog } from "./AdDialog";
import { CandidateList } from "./CandidateList";
import type { CandidateItem } from "./types";

const sections = [
  { value: "review", label: "To review" },
  { value: "progress", label: "Papers" },
  { value: "applied", label: "Applied" },
] as const;

export function App() {
  const [open, setOpen] = createSignal<CandidateItem | undefined>();

  return (
    <Tabs defaultValue="review" class="shell">
      <header class="top">
        <h1>ArbetsWatch</h1>
      </header>
      {sections.map((s) => (
        <TabsPanel value={s.value} class="panel">
          <CandidateList tab={s.value} onOpen={(item) => setOpen(item)} />
        </TabsPanel>
      ))}
      <TabsList aria-label="Sections" class="tabbar">
        {sections.map((s) => (
          <TabsTab value={s.value} class="tab">
            {s.label}
          </TabsTab>
        ))}
      </TabsList>
      <AdDialog item={open()} onClose={() => setOpen(undefined)} />
    </Tabs>
  );
}
