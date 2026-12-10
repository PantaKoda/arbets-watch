import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/solid/tabs";
import { PreferencesView } from "./Preferences";
import { RulesView } from "./Rules";
import { SettingsView } from "./Settings";
import { StorageView } from "./Storage";

const sections = [
  { value: "preferences", label: "Preferences" },
  { value: "settings", label: "Settings" },
  { value: "rules", label: "Rules" },
  { value: "storage", label: "Storage" },
] as const;

export function More() {
  return (
    <Tabs defaultValue="preferences">
      <TabsList aria-label="More" class="subtabs">
        {sections.map((s) => (
          <TabsTab value={s.value} class="subtab">
            {s.label}
          </TabsTab>
        ))}
      </TabsList>
      <TabsPanel value="preferences" class="page">
        <PreferencesView />
      </TabsPanel>
      <TabsPanel value="settings" class="page">
        <SettingsView />
      </TabsPanel>
      <TabsPanel value="rules" class="page">
        <RulesView />
      </TabsPanel>
      <TabsPanel value="storage" class="page">
        <StorageView />
      </TabsPanel>
    </Tabs>
  );
}
