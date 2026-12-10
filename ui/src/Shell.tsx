// The frame around every screen: the navigation bar (logo, menu with submenus, status, theme), the phone's menu
// drawer, the footer and the notice. The status is loaded once here and shared with the pages.
import type { JSX } from "@solidjs/web";
import { useLocation } from "@solidjs/router";
import { Accordion, AccordionHeader, AccordionItem, AccordionPanel, AccordionTrigger } from "@ui-sdk/solid/accordion";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle, DrawerTrigger } from "@ui-sdk/solid/drawer";
import { Menu, MenuContent, MenuGroupLabel, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/solid/menu";
import {
  NavigationMenu, NavigationMenuContent, NavigationMenuItem, NavigationMenuLink, NavigationMenuList, NavigationMenuTrigger, NavigationMenuViewport,
} from "@ui-sdk/solid/navigation-menu";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/solid/popover";
import { Errored, For, Loading, Show, createContext, createMemo, createSignal, onSettled, useContext } from "solid-js";
import { api, describe } from "./api";
import { Icon, LogoMark } from "./Icon";
import { ageText } from "./logic";
import { NAV, groupOf, isCurrent, isGroup, to, type NavGroup, type NavLink } from "./nav";
import { NoticeBar } from "./Notice";
import { epoch, now, poll, reload, setNow, tick } from "./state";
import { setThemeChoice, themeChoice, watchSystemTheme, type Mode } from "./theme";
import type { Status } from "./types";

const STATUS_POLL_MS = 60_000;

export const StatusContext = createContext<() => Status>();

export function useStatus(): () => Status {
  return useContext(StatusContext);
}

export function Shell(props: { children?: JSX.Element }) {
  const status = createMemo(async () => {
    epoch();
    tick();
    return api<Status>("/api/pipeline/status");
  });

  onSettled(() => {
    const stopTheme = watchSystemTheme();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        setNow(Date.now());
        poll();
      }
    }, STATUS_POLL_MS);
    return () => {
      clearInterval(timer);
      stopTheme();
    };
  });

  return (
    <StatusContext value={status}>
      <a class="skip-link" href="#main">
        Skip to content
      </a>
      <header class="site-header">
        <div class="container header-inner">
          <a class="brand" href={to("/review")} aria-label="ArbetsWatch: To review">
            <LogoMark />
            <span class="wordmark" aria-hidden="true">
              Arbets<span class="wordmark-accent">Watch</span>
            </span>
          </a>
          <DesktopNav />
          <div class="header-tools">
            <StatusIndicator />
            <ThemeMenu />
            <MobileMenu />
          </div>
        </div>
      </header>
      <main id="main" class="site-main" tabindex="-1">
        <div class="container">{props.children}</div>
      </main>
      <footer class="site-footer">
        <div class="container footer-inner">
          <span class="footer-brand">
            <LogoMark size={20} /> ArbetsWatch
          </span>
          <StatusLine />
          <nav aria-label="Footer" class="footer-links">
            <a href={to("/help")}>How it works</a>
            <a href={to("/settings/appearance")}>Appearance</a>
            <a href={to("/settings/pc")}>The PC</a>
            <a href={to("/settings/downloads")}>Downloads</a>
          </nav>
        </div>
      </footer>
      <NoticeBar />
    </StatusContext>
  );
}

/** A count from the status next to a menu label; nothing while loading or on error. */
function Count(props: { tab?: string }) {
  const status = useStatus();
  return (
    <Show when={props.tab}>
      {(tab) => (
        <Errored fallback="">
          <Loading fallback="">
            <Show when={(status().tabs[tab()] ?? 0) > 0}>
              <span class="nav-count" aria-label={`${status().tabs[tab()]} ads`}>
                {String(status().tabs[tab()])}
              </span>
            </Show>
          </Loading>
        </Errored>
      )}
    </Show>
  );
}

function DesktopNav() {
  const location = useLocation();
  const current = (href: string) => isCurrent(href, location.pathname);
  const activeGroup = createMemo(() => groupOf(location.pathname)?.id);

  return (
    <NavigationMenu aria-label="Main" class="desktop-nav" delay={120} closeDelay={160}>
      <NavigationMenuList class="nav-list">
        <For each={NAV}>
          {(entry) =>
            isGroup(entry) ? (
              <NavigationMenuItem value={entry.id} class="nav-item">
                <NavigationMenuTrigger class="nav-trigger" data-active={activeGroup() === entry.id ? "" : undefined}>
                  {entry.label}
                  <Icon name="chevronDown" size={16} class="nav-chevron" />
                </NavigationMenuTrigger>
                <NavigationMenuContent class="nav-panel">
                  <GroupPanel group={entry} current={current} />
                </NavigationMenuContent>
              </NavigationMenuItem>
            ) : (
              <NavigationMenuItem class="nav-item">
                <NavigationMenuLink href={entry.href} current={current(entry.href)} class="nav-link">
                  {entry.label}
                  <Count tab={entry.count} />
                </NavigationMenuLink>
              </NavigationMenuItem>
            )
          }
        </For>
      </NavigationMenuList>
      <NavigationMenuViewport class="nav-viewport" sideOffset={8} collisionPadding={12} />
    </NavigationMenu>
  );
}

function GroupPanel(props: { group: NavGroup; current: (href: string) => boolean }) {
  const wide = () => props.group.items.length > 6;
  return (
    <div class="nav-panel-inner" data-wide={wide() ? "" : undefined}>
      <p class="nav-panel-hint">{props.group.hint}</p>
      <ul class="nav-panel-list">
        <For each={props.group.items}>
          {(item) => (
            <li>
              <NavigationMenuLink href={item.href} current={props.current(item.href)} class="nav-panel-link">
                <span class="nav-panel-label">
                  {item.label}
                  <Count tab={item.count} />
                </span>
                <Show when={item.hint}>
                  <span class="nav-panel-text">{item.hint}</span>
                </Show>
              </NavigationMenuLink>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}

function MobileMenu() {
  const location = useLocation();
  const [open, setOpen] = createSignal(false);
  const current = (href: string) => isCurrent(href, location.pathname);
  const openGroups = () => {
    const g = groupOf(location.pathname);
    return g ? [g.id] : [];
  };

  // A link in the drawer navigates; the drawer then closes itself.
  const linkProps = (item: NavLink) => ({
    href: item.href,
    "aria-current": current(item.href) ? ("page" as const) : undefined,
    onClick: () => setOpen(false),
  });

  return (
    <Drawer side="right" open={open()} onOpenChange={setOpen}>
      <DrawerTrigger class="icon-button menu-button" aria-label="Menu">
        <Icon name="menu" />
      </DrawerTrigger>
      <DrawerBackdrop class="drawer-backdrop" />
      <DrawerContent class="drawer" initialFocus="content">
        <div class="drawer-head">
          <DrawerTitle class="drawer-title">
            <LogoMark size={24} /> Menu
          </DrawerTitle>
          <DrawerClose class="icon-button" aria-label="Close menu">
            <Icon name="close" />
          </DrawerClose>
        </div>
        <nav aria-label="Main" class="drawer-nav">
          <ul class="drawer-list">
            <For each={NAV.filter((e) => !isGroup(e)) as NavLink[]}>
              {(item) => (
                <li>
                  <a class="drawer-link" {...linkProps(item)}>
                    <span>{item.label}</span>
                    <Count tab={item.count} />
                  </a>
                </li>
              )}
            </For>
          </ul>
          <Accordion multiple defaultValue={openGroups()} class="drawer-groups">
            <For each={NAV.filter(isGroup)}>
              {(group) => (
                <AccordionItem value={group.id} class="drawer-group">
                  <AccordionHeader class="drawer-group-header">
                    <AccordionTrigger class="drawer-group-trigger">
                      <span>{group.label}</span>
                      <Icon name="chevronDown" size={18} class="drawer-chevron" />
                    </AccordionTrigger>
                  </AccordionHeader>
                  <AccordionPanel class="drawer-group-panel">
                    <ul class="drawer-sublist">
                      <For each={group.items}>
                        {(item) => (
                          <li>
                            <a class="drawer-sublink" {...linkProps(item)}>
                              <span>{item.label}</span>
                              <Count tab={item.count} />
                            </a>
                          </li>
                        )}
                      </For>
                    </ul>
                  </AccordionPanel>
                </AccordionItem>
              )}
            </For>
          </Accordion>
        </nav>
        <div class="drawer-foot">
          <StatusLine />
        </div>
      </DrawerContent>
    </Drawer>
  );
}

/** Fresh: ads refreshed within the hour and the PC seen today. */
function health(s: Status, nowMs: number): "ok" | "warn" {
  const age = (iso: string | undefined) => (iso ? nowMs - Date.parse(iso) : Number.POSITIVE_INFINITY);
  return age(s.lastRefreshUtc) < 60 * 60_000 && age(s.pcLastSeenUtc) < 24 * 60 * 60_000 ? "ok" : "warn";
}

function StatusIndicator() {
  const status = useStatus();
  return (
    <Popover>
      <PopoverTrigger class="status-chip" aria-label="Status">
        <Errored
          fallback={
            <>
              <span class="status-dot" data-health="error" />
              <span class="status-chip-text">Offline</span>
            </>
          }
        >
          <Loading fallback={<span class="status-dot" data-health="loading" />}>
            <span class="status-dot" data-health={health(status(), now())} />
            <span class="status-chip-text">{ageText(status().lastRefreshUtc, now())}</span>
          </Loading>
        </Errored>
      </PopoverTrigger>
      <PopoverContent class="popover status-popover" sideOffset={8} align="end">
        <PopoverTitle class="popover-title">Status</PopoverTitle>
        <Errored fallback={(error) => <p class="danger-text">{describe(error())}</p>}>
          <Loading fallback={<p class="muted">Connecting…</p>}>
            <dl class="facts compact">
              <div class="fact">
                <dt>Ads refreshed</dt>
                <dd>{ageText(status().lastRefreshUtc, now())}</dd>
              </div>
              <div class="fact">
                <dt>PC last seen</dt>
                <dd>{ageText(status().pcLastSeenUtc, now())}</dd>
              </div>
              <div class="fact">
                <dt>Last export</dt>
                <dd>{ageText(status().lastExportUtc, now())}</dd>
              </div>
            </dl>
          </Loading>
        </Errored>
        <div class="popover-actions">
          <button
            type="button"
            class="button small"
            onClick={() => {
              setNow(Date.now());
              reload();
            }}
          >
            <Icon name="refresh" size={16} />
            Reload
          </button>
          <a class="button small quiet" href={to("/settings/pc")}>
            Details
          </a>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** "Ads refreshed 5 min ago · PC seen 2 h ago", for the footer and the drawer. */
function StatusLine() {
  const status = useStatus();
  return (
    <p class="status-line">
      <Errored fallback={(error) => <span class="danger-text">{describe(error())}</span>}>
        <Loading fallback={<span>Connecting…</span>}>
          <span class="status-dot" data-health={health(status(), now())} />
          Ads refreshed {ageText(status().lastRefreshUtc, now())} · PC seen {ageText(status().pcLastSeenUtc, now())}
        </Loading>
      </Errored>
    </p>
  );
}

const MODES: { value: Mode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function ThemeMenu() {
  const icon = () => (themeChoice().mode === "dark" ? "moon" : themeChoice().mode === "light" ? "sun" : "monitor");
  return (
    <Menu>
      <MenuTrigger class="icon-button" aria-label="Theme">
        <Icon name={icon()} />
      </MenuTrigger>
      <MenuContent class="menu" sideOffset={8} align="end">
        <MenuRadioGroup value={themeChoice().mode} onValueChange={(value) => setThemeChoice({ mode: value as Mode })}>
          <MenuGroupLabel class="menu-label">Theme</MenuGroupLabel>
          <For each={MODES}>
            {(m) => (
              <MenuRadioItem value={m.value} class="menu-item">
                <MenuItemIndicator class="menu-indicator">
                  <Icon name="check" size={16} />
                </MenuItemIndicator>
                {m.label}
              </MenuRadioItem>
            )}
          </For>
        </MenuRadioGroup>
        <MenuSeparator class="menu-separator" />
        <MenuItem class="menu-item" render={(p) => <a {...p} href={to("/settings/appearance")} />}>
          <Icon name="palette" size={16} />
          Colour themes…
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
