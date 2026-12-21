"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
  Flame,
  FolderKanban,
  LayoutDashboard,
  Sparkles,
  BookOpen,
  CalendarDays,
  Inbox,
  Clock,
  Settings,
  BarChart3,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  Network,
  Orbit,
  ScanSearch,
  Wrench,
  Images,
  MonitorSmartphone,
  BrainCircuit,
  Bot,
  Mail,
  MessageSquare,
  Star,
  Search,
  ChevronDown,
  CornerDownLeft,
  Compass,
  Crosshair,
  Command,
  Clapperboard,
  Zap,
  GraduationCap,
  LifeBuoy,
  SlidersHorizontal,
  Film,
  Workflow,
  Lightbulb,
  WandSparkles,
} from "lucide-react";
import { findSkills, findTasks, runSkillPrompt } from "@/lib/skill-finder";
import { cn } from "@/lib/cn";
import { APP_NAME, LOGO_PATH } from "@/lib/brand";
import { ThemeToggle } from "@/components/theme-toggle";
import { useBrainPanel } from "@/lib/brain-panel";
import { seenTasks, runKey, useRuns } from "@/lib/run-watch";
import { BrainFind, BrainFocus, BrainSearch, BrainViewControls } from "@/components/brain/brain-panel";

type NavItem = { href: string; label: string; icon: typeof Orbit; keywords?: string };

const groups: { name: string; items: NavItem[] }[] = [
  {
    name: "Daily",
    items: [
      { href: "/", label: "Brain", icon: Orbit, keywords: "home ask command" },
      { href: "/today", label: "Today", icon: LayoutDashboard, keywords: "dashboard standup" },
      { href: "/habits", label: "Habits", icon: Flame, keywords: "streaks discipline grit hard thing check-in routine" },
      { href: "/chat", label: "Chat", icon: MessageSquare, keywords: "talk celeste hermes" },
      { href: "/projects", label: "Projects", icon: FolderKanban, keywords: "workspaces parallel side by side workstreams threads multitask" },
      { href: "/chat?learn=1", label: "Learn", icon: GraduationCap, keywords: "learning station study browse web read quiz notes together internet" },
      { href: "/inbox", label: "Inbox", icon: Mail, keywords: "email gmail" },
    ],
  },
  {
    name: "Brain",
    items: [
      { href: "/memory", label: "Memory", icon: BrainCircuit, keywords: "remember notes" },
      { href: "/wiki", label: "Wiki", icon: BookOpen, keywords: "pages knowledge" },
      { href: "/graph", label: "Graph", icon: Network, keywords: "links map" },
      { href: "/ideas", label: "Idea Map", icon: Lightbulb, keywords: "references inspiration images techniques moodboard sort visual" },
      { href: "/journal", label: "Journal", icon: CalendarDays, keywords: "daily log" },
      { href: "/sources", label: "Sources", icon: Inbox, keywords: "ingest upload files" },
    ],
  },
  {
    name: "Work",
    items: [
      { href: "/map", label: "Business Map", icon: Workflow, keywords: "company departments org chart systems procedures sop strategy tools" },
      { href: "/skills", label: "Skills", icon: Sparkles, keywords: "packs run" },
      { href: "/sessions", label: "Sessions", icon: Bot, keywords: "agents claude codex" },
      { href: "/teardowns", label: "Teardowns", icon: ScanSearch, keywords: "reverse engineer" },
      { href: "/polish", label: "Polish", icon: WandSparkles, keywords: "design redesign clean up before after screenshot ui look slop" },
      { href: "/automations", label: "Automations", icon: Clock, keywords: "cron schedule" },
      { href: "/tools", label: "Tools", icon: Wrench, keywords: "connections mcp" },
    ],
  },
  {
    name: "Media",
    items: [
      { href: "/media", label: "Media Lab", icon: Clapperboard, keywords: "breakdown analyze image video picture photo upload" },
      { href: "/steer", label: "Steer", icon: SlidersHorizontal, keywords: "write story fiction steer realtime knob vector tone tension scrub" },
      { href: "/library", label: "Library", icon: Images, keywords: "photos pictures search images" },
      { href: "/editor", label: "Editor", icon: Film, keywords: "video edit cut timeline premiere trim export" },
    ],
  },
  {
    name: "System",
    items: [
      { href: "/preview", label: "Preview", icon: MonitorSmartphone, keywords: "mobile view" },
      { href: "/insights", label: "Insights", icon: BarChart3, keywords: "stats usage cost" },
      { href: "/backups", label: "Backups", icon: LifeBuoy, keywords: "model fallback keys sign in openrouter credits api key env restore" },
      { href: "/settings", label: "Settings", icon: Settings, keywords: "config preferences" },
    ],
  },
];

const allItems = groups.flatMap((g) => g.items);

/** Ctrl+1..4 jumps to the main pages, shown as hints beside the links. */
const HOTKEYS: Record<string, number> = { "/chat": 1, "/projects": 2, "/chat?learn=1": 3, "/": 4 };
const HOTKEY_HREF = Object.fromEntries(Object.entries(HOTKEYS).map(([h, n]) => [String(n), h]));

/** Navigate, reloading when only the query changes on the same page (Chat ⇄ Learn): a client push would not restart it. */
function goTo(router: ReturnType<typeof useRouter>, href: string) {
  if (href.includes("?") ? window.location.pathname === href.split("?")[0] : window.location.search.includes("learn=1") && href === "/chat") window.location.assign(href);
  else router.push(href);
}

type Systems = { at: number; console: boolean; gateway: boolean | null; model: string; outbox: number };

const BRAIN_FOLDED = ["Media", "System"];
const SEARCH_PAGES = groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.name })));
type Badge = { n: number; tone: "accent" | "live" | "warn"; title: string };
const BADGE_PILL: Record<Badge["tone"], string> = {
  accent: "bg-[hsl(var(--accent-base)/0.18)] text-[hsl(var(--accent-base))]",
  live: "bg-[hsl(var(--status-ok)/0.15)] text-[hsl(var(--status-ok))]",
  warn: "bg-amber-400/15 text-amber-500",
};
const BADGE_DOT: Record<Badge["tone"], string> = {
  accent: "bg-[hsl(var(--accent-base))]",
  live: "bg-[hsl(var(--status-ok))] animate-pulse",
  warn: "bg-amber-500",
};

function isActive(path: string, href: string) {
  return path === href || (href !== "/" && path.startsWith(href));
}

function readJSON<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function Nav({ agent = "Celeste", skills = [], token }: { agent?: string; skills?: PaletteSkill[]; token?: string }) {
  const path = usePathname();
  const router = useRouter();
  const [systems, setSystems] = useState<Systems | null>(null);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [hermesUp, setHermesUp] = useState<boolean | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [pins, setPins] = useState<string[]>([]);
  const [folded, setFolded] = useState<string[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // On the Brain page the panel also carries Brain's search, Find and Focus.
  const brain = useBrainPanel();
  const [brainTab, setBrainTab] = useState<"pages" | "find" | "focus">("pages");
  const selId = brain?.sel?.id;
  useEffect(() => { if (selId) setBrainTab("focus"); }, [selId]);
  const showBrain = Boolean(brain) && !collapsed;
  // On Brain the panel also holds the brain tools, so Media and System start folded there.
  const [brainOpened, setBrainOpened] = useState<string[]>([]);
  const isFolded = (name: string) =>
    folded.includes(name) || (Boolean(brain) && BRAIN_FOLDED.includes(name) && !brainOpened.includes(name));

  // Live badges: mail that needs you, chats still working, projects waiting on you.
  const { runs } = useRuns(token);
  const [inboxCount, setInboxCount] = useState(0);
  useEffect(() => {
    if (!token) return;
    let stop = false;
    const load = () => fetch("/api/inbox?count=1", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (!stop && d) setInboxCount(d.count ?? 0); }).catch(() => {});
    void load();
    const id = setInterval(load, 180_000);
    return () => { stop = true; clearInterval(id); };
  }, [token]);
  const badges = useMemo(() => {
    const seen = seenTasks();
    const chatRunning = runs.filter((r) => r.status === "running" && !r.project).length;
    const projRunning = runs.filter((r) => r.status === "running" && r.project).length;
    const waiting = runs.filter((r) => r.project && r.asks && !seen.has(runKey(r))).length;
    const out: Record<string, Badge> = {};
    if (inboxCount) out["/inbox"] = { n: inboxCount, tone: "accent", title: `${inboxCount} ${inboxCount === 1 ? "email needs" : "emails need"} you` };
    if (chatRunning) out["/chat"] = { n: chatRunning, tone: "live", title: `${chatRunning} ${chatRunning === 1 ? "chat is" : "chats are"} working` };
    if (waiting) out["/projects"] = { n: waiting, tone: "warn", title: `${waiting} waiting on you` };
    else if (projRunning) out["/projects"] = { n: projRunning, tone: "live", title: `${projRunning} working` };
    return out;
  }, [runs, inboxCount]);

  // The Brain graph fills the space beside the panel, so it follows the panel's width.
  useEffect(() => {
    document.documentElement.style.setProperty("--aos-nav-w", collapsed ? "60px" : "236px");
  }, [collapsed]);

  useEffect(() => {
    if (localStorage.getItem("nav-collapsed") === "true") setCollapsed(true);
    setPins(readJSON<string[]>("nav-pins", []));
    setFolded(readJSON<string[]>("nav-folded", []));
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    localStorage.setItem("nav-collapsed", String(collapsed));
    localStorage.setItem("nav-pins", JSON.stringify(pins));
    localStorage.setItem("nav-folded", JSON.stringify(folded));
  }, [collapsed, pins, folded, loaded]);

  useEffect(() => {
    fetch("/api/hermes-status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) {
          setHermesUp(Boolean(d.running));
          setModel(d.model ?? null);
        }
      })
      .catch(() => setHermesUp(false));
  }, []);

  // The footer's "systems live" line: the Console's own health check (no token needed), after the
  // page settles and then once a minute. A failed fetch means the Console itself isn't answering.
  useEffect(() => {
    let stop = false;
    const load = () => fetch("/api/health?full=1", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (stop) return;
        setSystems(d
          ? { at: Date.now(), console: true, gateway: d.gateway ? Boolean(d.gateway.running) : null, model: d.model?.state ?? "unknown", outbox: Number(d.outbox) || 0 }
          : { at: Date.now(), console: false, gateway: null, model: "unknown", outbox: 0 });
      })
      .catch(() => { if (!stop) setSystems({ at: Date.now(), console: false, gateway: null, model: "unknown", outbox: 0 }); });
    const first = setTimeout(load, 3000);
    const id = setInterval(load, 60_000);
    return () => { stop = true; clearTimeout(first); clearInterval(id); };
  }, []);

  // Ctrl+K / Cmd+K opens the quick-jump box from anywhere; other parts of the
  // shell (top bar, Brain HUD) open it with the "aos:quickjump" window event.
  // Ctrl+1..4 jump straight to the main pages.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && HOTKEY_HREF[e.key]) {
        e.preventDefault();
        setPaletteOpen(false);
        goTo(router, HOTKEY_HREF[e.key]);
      }
    };
    const onOpen = () => setPaletteOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("aos:quickjump", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("aos:quickjump", onOpen);
    };
  }, [router]);

  const togglePin = (href: string) =>
    setPins((p) => (p.includes(href) ? p.filter((h) => h !== href) : [...p, href]));
  const toggleFold = (name: string) => {
    if (brain && BRAIN_FOLDED.includes(name) && !folded.includes(name)) {
      setBrainOpened((o) => (o.includes(name) ? o.filter((n) => n !== name) : [...o, name]));
      return;
    }
    setFolded((f) => (f.includes(name) ? f.filter((n) => n !== name) : [...f, name]));
  };

  const pinnedItems = pins
    .map((h) => allItems.find((i) => i.href === h))
    .filter(Boolean) as NavItem[];

  const sidebarWidth = collapsed ? "md:w-[60px]" : "md:w-[236px]";

  const renderLink = (item: NavItem, keyPrefix: string) => {
    const { href, label, icon: Icon } = item;
    const active = isActive(path, href);
    const hotkey = HOTKEYS[href];
    const pinned = pins.includes(href);
    return (
      <div key={keyPrefix + href} className="group relative">
        <Link
          href={href}
          onClick={() => setOpen(false)}
          title={collapsed ? (hotkey ? `${label} (Ctrl ${hotkey})` : label) : undefined}
          aria-keyshortcuts={hotkey ? `Control+${hotkey}` : undefined}
          aria-current={active ? "page" : undefined}
          className={cn(
            "nav-link relative flex items-center gap-2.5 rounded-md transition-colors duration-150",
            collapsed ? "justify-center px-1.5 py-2" : "px-2.5 py-[5px] pr-8",
            active
              ? "text-[hsl(var(--fg-primary))] font-medium bg-[hsl(var(--accent-base)/0.10)]"
              : "text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))] hover:bg-[hsl(var(--bg-elevated))]",
          )}
        >
          {active && (
            <span className="absolute -left-2 top-1/2 -translate-y-1/2 h-4 w-[3px] rounded-r-full bg-[hsl(var(--accent-base))]" />
          )}
          <Icon
            className={cn(
              "h-4 w-4 shrink-0",
              active ? "text-[hsl(var(--accent-base))]" : "text-[hsl(var(--fg-dim))]",
            )}
          />
          {!collapsed && <span className="text-[13px]">{label}</span>}
          {!collapsed && hotkey && !badges[href] && (
            <kbd aria-hidden className="ml-auto font-mono text-[9.5px] text-[hsl(var(--fg-dim))] opacity-60 transition-opacity group-hover:opacity-0">^{hotkey}</kbd>
          )}
          {badges[href] && (collapsed
            ? <span title={badges[href].title} className={cn("absolute right-1 top-1 h-2 w-2 rounded-full", BADGE_DOT[badges[href].tone])} />
            : <span title={badges[href].title} className={cn("ml-auto min-w-[18px] rounded-full px-1.5 text-center font-mono text-[10px] leading-[16px] transition-opacity group-hover:opacity-0", BADGE_PILL[badges[href].tone])}>
                {badges[href].tone === "live" && <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-current align-middle" />}
                {badges[href].n > 99 ? "99+" : badges[href].n}
              </span>)}
        </Link>
        {!collapsed && (
          <button
            onClick={() => togglePin(href)}
            aria-label={pinned ? `Unpin ${label}` : `Pin ${label}`}
            title={pinned ? "Unpin" : "Pin to top"}
            className={cn(
              "dense absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded transition-opacity",
              pinned ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-60 hover:!opacity-100",
            )}
          >
            <Star
              className={cn(
                "h-3 w-3",
                pinned
                  ? "fill-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]"
                  : "text-[hsl(var(--fg-dim))]",
              )}
            />
          </button>
        )}
      </div>
    );
  };

  const sectionLabel = (name: string, foldable: boolean) =>
    collapsed ? (
      <div className="mx-2 my-1.5 border-t border-[hsl(var(--border-default))]" />
    ) : (
      <button
        onClick={foldable ? () => toggleFold(name) : undefined}
        className={cn(
          "dense flex w-full items-center justify-between px-2.5 pt-4 pb-1 font-mono text-[10px] uppercase tracking-[0.16em] text-[hsl(var(--fg-dim))]",
          foldable ? "hover:text-[hsl(var(--fg-secondary))]" : "cursor-default",
        )}
      >
        <span>{name}</span>
        {foldable && (
          <ChevronDown
            className={cn("h-3 w-3 transition-transform", isFolded(name) && "-rotate-90")}
          />
        )}
      </button>
    );

  return (
    <>
      {/* Mobile top bar */}
      <div className="flex items-center justify-between border-b border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-3 md:hidden dense">
        <Link
          href="/"
          className="font-mono text-xs font-medium tracking-[0.16em] text-[hsl(var(--fg-secondary))] uppercase"
        >
          Console
        </Link>
        <div className="flex items-center gap-1">
          <button className="dense p-2" aria-label="Quick jump" onClick={() => setPaletteOpen(true)}>
            <Search className="h-5 w-5" />
          </button>
          <button
            className="dense p-2"
            aria-label="Toggle navigation"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile drawer overlay */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-[hsl(var(--bg-page)/0.8)] backdrop-blur-sm md:hidden"
          onClick={() => setOpen(false)}
        />
      )}

      {/* Sidebar / drawer */}
      <aside
        className={cn(
          "border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] dense",
          "md:flex md:flex-col md:border-r md:sticky md:top-0 md:h-screen md:self-start md:shrink-0 md:transition-all md:duration-200",
          sidebarWidth,
          open
            ? "fixed top-0 left-0 z-50 flex h-screen w-64 flex-col border-r"
            : "hidden md:flex",
        )}
      >
        {/* Logo / brand + collapse toggle (desktop) */}
        <div className={cn("hidden md:flex items-center justify-between pb-3 pt-4", collapsed ? "px-2" : "pl-4 pr-3")}>
          <Link
            href="/"
            className={cn("flex items-center gap-2.5", collapsed && "mx-auto")}
            aria-label={APP_NAME}
          >
            <BrandMark />
            {!collapsed && (
              <span className="flex flex-col leading-tight">
                <span className="brand-name">
                  {APP_NAME}
                </span>
                <span className="font-mono text-[9px] uppercase tracking-[0.18em] text-[hsl(var(--fg-dim))]">
                  with {agent}
                </span>
              </span>
            )}
          </Link>
          {!collapsed && brain && (
            <button
              onClick={() => setPaletteOpen(true)}
              title="Jump to any page (Ctrl K)"
              className="dense ml-auto mr-1 flex items-center gap-0.5 rounded border border-[hsl(var(--border-default))] px-1.5 py-0.5 font-mono text-[10px] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))] hover:border-[hsl(var(--fg-dim))] transition-colors"
            >
              <Command className="h-3 w-3" />K
            </button>
          )}
          {!collapsed && (
            <button
              onClick={() => setCollapsed(true)}
              className="dense p-1 rounded hover:bg-[hsl(var(--bg-page))] transition-colors"
              aria-label="Collapse sidebar"
            >
              <PanelLeftClose className="h-4 w-4 text-[hsl(var(--fg-dim))]" />
            </button>
          )}
        </div>
        {collapsed && (
          <button
            onClick={() => setCollapsed(false)}
            className="dense hidden md:flex mx-auto mb-1 p-1 rounded hover:bg-[hsl(var(--bg-page))] transition-colors"
            aria-label="Expand sidebar"
          >
            <PanelLeftOpen className="h-4 w-4 text-[hsl(var(--fg-dim))]" />
          </button>
        )}

        {/* Mobile close */}
        {open && (
          <div className="flex items-center justify-between p-4 md:hidden">
            <Link
              href="/"
              onClick={() => setOpen(false)}
              className="font-mono text-xs font-medium tracking-[0.18em] text-[hsl(var(--fg-secondary))] uppercase"
            >
              Console
            </Link>
            <button onClick={() => setOpen(false)} className="dense p-1" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Quick jump trigger (desktop has it in the top bar; collapsed keeps the icon) */}
        <div className={cn("px-2", !collapsed && "md:hidden", showBrain && "hidden")}>
          <button
            onClick={() => {
              setOpen(false);
              setPaletteOpen(true);
            }}
            title={collapsed ? "Quick jump (Ctrl+K)" : undefined}
            className={cn(
              "dense flex w-full items-center gap-2 rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--fg-dim))] transition-colors",
              collapsed ? "justify-center px-1.5 py-2" : "px-2.5 py-1.5",
            )}
          >
            <Search className="h-3.5 w-3.5 shrink-0" />
            {!collapsed && (
              <>
                <span className="text-xs flex-1 text-left">Jump to…</span>
                <kbd className="font-mono text-[10px] opacity-70">Ctrl K</kbd>
              </>
            )}
          </button>
        </div>

        {/* Brain page: search the brain, and Find / Focus beside the page list */}
        {showBrain && brain && (
          <div className="space-y-2 px-2 pb-2">
            <BrainSearch b={brain} pages={SEARCH_PAGES} skills={skills} />
            <div className="grid grid-cols-3 gap-0.5 rounded-md bg-[hsl(var(--bg-elevated))] p-0.5" role="tablist" aria-label="Panel">
              {([
                { id: "pages", label: "Pages", icon: Compass },
                { id: "find", label: "Find", icon: Search },
                { id: "focus", label: "Focus", icon: Crosshair },
              ] as const).map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" role="tab" aria-selected={brainTab === id} onClick={() => setBrainTab(id)}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded py-1 text-[11px] font-medium transition-colors",
                    brainTab === id
                      ? "bg-[hsl(var(--bg-surface))] text-[hsl(var(--fg-primary))] shadow-sm"
                      : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]",
                  )}>
                  <Icon className={cn("h-3.5 w-3.5", brainTab === id && "text-[hsl(var(--accent-base))]")} />
                  {label}
                  {id === "focus" && brain.sel && <span className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--accent-base))]" />}
                </button>
              ))}
            </div>
          </div>
        )}
        {showBrain && brain && brainTab === "find" && (
          <div className="flex-1 overflow-y-auto px-2 pb-3 pt-1"><BrainFind b={brain} /></div>
        )}
        {showBrain && brain && brainTab === "focus" && (
          <div className="flex-1 overflow-y-auto px-2 pb-3 pt-1"><BrainFocus b={brain} /></div>
        )}

        {/* Nav items */}
        <nav className={cn("flex flex-1 flex-col gap-0.5 px-2 pt-1 overflow-y-auto", showBrain && brainTab !== "pages" && "hidden")}>
          {pinnedItems.length > 0 && (
            <>
              {sectionLabel("Pinned", false)}
              {pinnedItems.map((item) => renderLink(item, "pin-"))}
            </>
          )}
          {groups.map((g) => (
            <div key={g.name} className="flex flex-col gap-0.5">
              {sectionLabel(g.name, true)}
              {(collapsed || !isFolded(g.name) || g.items.some((i) => isActive(path, i.href))) &&
                g.items
                  .filter((i) => collapsed || !isFolded(g.name) || isActive(path, i.href) || Boolean(badges[i.href]))
                  .map((item) => renderLink(item, ""))}
            </div>
          ))}
        </nav>

        {/* Bottom: Hermes status + theme toggle, always in view */}
        <div className={cn("border-t border-[hsl(var(--border-default))] py-3", collapsed ? "px-2 space-y-2" : "px-3")}>
          {showBrain && brain && <BrainViewControls b={brain} />}
          <div
            className={cn(
              "flex items-center gap-2",
              collapsed ? "flex-col" : "rounded-md bg-[hsl(var(--bg-elevated))] px-2.5 py-2",
            )}
            title={collapsed ? (hermesUp ? `Hermes online${model ? ` · ${model}` : ""}` : "Hermes offline") : undefined}
          >
            <span
              className={cn(
                "h-2 w-2 rounded-full shrink-0",
                hermesUp === null
                  ? "bg-[hsl(var(--fg-dim))]"
                  : hermesUp
                    ? "bg-[hsl(var(--status-ok))] status-pulsing"
                    : "bg-[hsl(var(--status-err))]",
              )}
            />
            {!collapsed && (
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                <span className="text-[11px] font-medium text-[hsl(var(--fg-secondary))]">
                  {hermesUp === null ? "Checking Hermes…" : hermesUp ? "Hermes online" : "Hermes offline"}
                </span>
                {model && (
                  <span className="font-mono text-[10px] text-[hsl(var(--fg-dim))] truncate">{model}</span>
                )}
              </span>
            )}
            <ThemeToggle compact className={collapsed ? "" : "shrink-0"} />
          </div>
          {!collapsed && systems && <SystemsLine s={systems} />}
        </div>
      </aside>

      {paletteOpen && (
        <QuickJump pins={pins} agent={agent} skills={skills} onClose={() => setPaletteOpen(false)} />
      )}
    </>
  );
}

/** Small orb mark that echoes the Brain view's core node. */
function BrandMark() {
  // The Dark Horse logo (lib/brand.ts).
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={LOGO_PATH} alt="" aria-hidden width={28} height={28}
      className="h-7 w-7 shrink-0 rounded-lg object-cover shadow-[0_0_0_1px_rgba(255,255,255,0.12),0_4px_14px_-4px_rgba(120,160,255,0.5)]" />
  );
}

type PaletteSkill = { name: string; suite: string; description: string };
type Row = { key: string; icon: typeof Orbit; label: string; sub?: string; group: string; pinned?: boolean; accent?: boolean; run: () => void };

/** One line under the Hermes card: console / gateway / model / outbox, each a lit or dark pip. */
function SystemsLine({ s }: { s: Systems }) {
  const parts: { k: string; state: "ok" | "warn" | "down" | "unknown"; title: string }[] = [
    { k: "con", state: s.console ? "ok" : "down", title: s.console ? "Console answering" : "Console not answering" },
    { k: "gw", state: s.gateway === null ? "unknown" : s.gateway ? "ok" : "down", title: s.gateway ? "Hermes gateway running" : s.gateway === false ? "Hermes gateway down" : "Gateway not checked" },
    { k: "mdl", state: s.model === "ok" ? "ok" : s.model === "degraded" ? "warn" : s.model === "down" ? "down" : "unknown", title: `Model chain: ${s.model}` },
    { k: "out", state: s.outbox ? "warn" : "ok", title: s.outbox ? `${s.outbox} message${s.outbox === 1 ? "" : "s"} waiting to send` : "Nothing waiting to send" },
  ];
  const bad = parts.filter((p) => p.state === "down").length;
  const warn = parts.filter((p) => p.state === "warn").length;
  const live = parts.filter((p) => p.state === "ok").length;
  const label = bad ? `${live}/${parts.length} live · ${bad} down` : warn ? `${live}/${parts.length} live · degraded` : `${live}/${parts.length} systems live`;
  const tone = bad ? "down" : warn ? "warn" : "ok";
  const time = new Date(s.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return (
    <div role="status" aria-label={`${label}: ${parts.map((p) => p.title).join(", ")}. Checked ${time}.`}
      title={`Checked ${time}`} className="systems-line mt-1.5 flex items-center gap-2 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.08em] text-[hsl(var(--fg-dim))]">
      <span className={cn("sys-pip", `sys-${tone}`, tone === "ok" && "status-pulsing")} aria-hidden />
      <span className={cn("flex-1 truncate", tone !== "ok" && `sys-text-${tone}`)}>{label}</span>
      <span className="flex items-center gap-1" aria-hidden>
        {parts.map((p) => <span key={p.k} title={p.title} className={cn("sys-seg", `sys-${p.state}`)} />)}
      </span>
    </div>
  );
}

function QuickJump({ pins, agent, skills, onClose }: { pins: string[]; agent: string; skills: PaletteSkill[]; onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const go = useCallback(
    (href: string) => {
      onClose();
      // Already on that page (Chat with a new ?q=): a client push would not restart it, so load it fresh.
      goTo(router, href);
    },
    [onClose, router],
  );

  const rows = useMemo<Row[]>(() => {
    const term = q.trim().toLowerCase();
    const pages = groups
      .flatMap((g) =>
        g.items.map((i) => {
          const label = i.label.toLowerCase();
          let score = -1;
          if (!term) score = pins.includes(i.href) ? 2 : 1;
          else if (label.startsWith(term)) score = 4;
          else if (label.includes(term)) score = 3;
          else if ((i.keywords ?? "").includes(term) || g.name.toLowerCase().includes(term)) score = 2;
          return { i, g: g.name, score };
        }),
      )
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, term ? 5 : 30)
      .map<Row>(({ i, g }) => ({ key: i.href, icon: i.icon, label: i.label, group: g, pinned: pins.includes(i.href), run: () => go(i.href) }));
    if (!term) return pages;

    const actions = findTasks(term).flatMap((t) =>
      (t.actions ?? []).map<Row>((a) => ({ key: `act:${a.href}:${a.label}`, icon: Zap, label: a.label, group: "Do it", accent: true, run: () => go(a.href) })),
    ).slice(0, 4);
    const seen = new Set<string>();
    const skillRows = term.length < 2 ? [] : findSkills(skills, term)
      .filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)))
      .slice(0, 5)
      .map<Row>((s) => ({
        key: `skill:${s.suite}/${s.name}`, icon: Sparkles, label: s.name, sub: s.description, group: "Skill",
        run: () => go(`/chat?q=${encodeURIComponent(runSkillPrompt(s.name))}`),
      }));
    const more: Row[] = skillRows.length
      ? [{ key: "more", icon: Wrench, label: `All tools and skills for “${q.trim()}”`, group: "Tools", run: () => go(`/tools?q=${encodeURIComponent(q.trim())}`) }]
      : [];
    const ask: Row = {
      key: "ask", icon: MessageSquare, label: `Ask ${agent}: “${q.trim()}”`, group: "Chat", accent: true,
      run: () => go(`/chat?q=${encodeURIComponent(q.trim())}`),
    };
    return [...actions, ...pages, ...skillRows, ...more, ask];
  }, [q, pins, skills, agent, go]);

  useEffect(() => setSel(0), [q]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, rows.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === "Enter" && rows[sel]) {
      e.preventDefault();
      rows[sel].run();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-[hsl(var(--bg-page)/0.7)] backdrop-blur-sm pt-[15vh] px-4"
      onClick={onClose}
    >
      <div
        className="dense w-full max-w-xl overflow-hidden rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[hsl(var(--border-default))] px-3 py-2.5">
          <Search className="h-4 w-4 text-[hsl(var(--fg-dim))]" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={`Go to a page, find a skill (“upload a photo”), or ask ${agent}…`}
            className="flex-1 bg-transparent text-sm text-[hsl(var(--fg-primary))] outline-none placeholder:text-[hsl(var(--fg-dim))]"
          />
          <kbd className="font-mono text-[10px] text-[hsl(var(--fg-dim))]">Esc</kbd>
        </div>
        <ul className="max-h-[55vh] overflow-y-auto py-1">
          {rows.map((r, idx) => {
            const Icon = r.icon;
            const first = idx > 0 && rows[idx - 1].group !== r.group && (r.group === "Skill" || r.group === "Chat");
            return (
              <li key={r.key} className={first ? "mt-1 border-t border-[hsl(var(--border-default))] pt-1" : ""}>
                <button
                  onMouseEnter={() => setSel(idx)}
                  onClick={r.run}
                  className={cn(
                    "flex w-full items-center gap-3 px-3 py-2 text-left text-sm",
                    idx === sel
                      ? r.accent ? "bg-[hsl(var(--accent-base)/0.12)] text-[hsl(var(--fg-primary))]" : "bg-[hsl(var(--bg-page))] text-[hsl(var(--fg-primary))]"
                      : "text-[hsl(var(--fg-secondary))]",
                  )}
                >
                  <Icon className={cn("h-4 w-4 shrink-0", r.accent || r.group === "Skill" ? "text-[hsl(var(--accent-base))]" : "")} />
                  <span className="min-w-0 flex-1 truncate">
                    <span className={r.group === "Skill" ? "font-mono text-[13px]" : ""}>{r.label}</span>
                    {r.sub && <span className="ml-2 text-xs text-[hsl(var(--fg-dim))]">{r.sub}</span>}
                  </span>
                  {r.pinned && <Star className="h-3 w-3 fill-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]" />}
                  <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-[hsl(var(--fg-dim))]">{r.group}</span>
                  {idx === sel && <CornerDownLeft className="h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))]" />}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}