"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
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
  Clapperboard,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { ThemeToggle } from "@/components/theme-toggle";

type NavItem = { href: string; label: string; icon: typeof Orbit; keywords?: string };

const groups: { name: string; items: NavItem[] }[] = [
  {
    name: "Daily",
    items: [
      { href: "/", label: "Brain", icon: Orbit, keywords: "home ask command" },
      { href: "/today", label: "Today", icon: LayoutDashboard, keywords: "dashboard standup" },
      { href: "/chat", label: "Chat", icon: MessageSquare, keywords: "talk celeste hermes" },
      { href: "/inbox", label: "Inbox", icon: Mail, keywords: "email gmail" },
    ],
  },
  {
    name: "Brain",
    items: [
      { href: "/memory", label: "Memory", icon: BrainCircuit, keywords: "remember notes" },
      { href: "/wiki", label: "Wiki", icon: BookOpen, keywords: "pages knowledge" },
      { href: "/graph", label: "Graph", icon: Network, keywords: "links map" },
      { href: "/journal", label: "Journal", icon: CalendarDays, keywords: "daily log" },
      { href: "/sources", label: "Sources", icon: Inbox, keywords: "ingest upload files" },
    ],
  },
  {
    name: "Work",
    items: [
      { href: "/skills", label: "Skills", icon: Sparkles, keywords: "packs run" },
      { href: "/sessions", label: "Sessions", icon: Bot, keywords: "agents claude codex" },
      { href: "/teardowns", label: "Teardowns", icon: ScanSearch, keywords: "reverse engineer" },
      { href: "/automations", label: "Automations", icon: Clock, keywords: "cron schedule" },
      { href: "/tools", label: "Tools", icon: Wrench, keywords: "connections mcp" },
    ],
  },
  {
    name: "Media",
    items: [
      { href: "/media", label: "Media Lab", icon: Clapperboard, keywords: "breakdown analyze image video picture photo upload" },
      { href: "/library", label: "Library", icon: Images, keywords: "photos pictures search images" },
    ],
  },
  {
    name: "System",
    items: [
      { href: "/preview", label: "Preview", icon: MonitorSmartphone, keywords: "mobile view" },
      { href: "/insights", label: "Insights", icon: BarChart3, keywords: "stats usage cost" },
      { href: "/settings", label: "Settings", icon: Settings, keywords: "config preferences" },
    ],
  },
];

const allItems = groups.flatMap((g) => g.items);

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

export function Nav() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [hermesUp, setHermesUp] = useState<boolean | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [pins, setPins] = useState<string[]>([]);
  const [folded, setFolded] = useState<string[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);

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

  // Ctrl+K / Cmd+K opens the quick-jump box from anywhere
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const togglePin = (href: string) =>
    setPins((p) => (p.includes(href) ? p.filter((h) => h !== href) : [...p, href]));
  const toggleFold = (name: string) =>
    setFolded((f) => (f.includes(name) ? f.filter((n) => n !== name) : [...f, name]));

  const pinnedItems = pins
    .map((h) => allItems.find((i) => i.href === h))
    .filter(Boolean) as NavItem[];

  const sidebarWidth = collapsed ? "md:w-[60px]" : "md:w-[220px]";

  const renderLink = (item: NavItem, keyPrefix: string) => {
    const { href, label, icon: Icon } = item;
    const active = isActive(path, href);
    const pinned = pins.includes(href);
    return (
      <div key={keyPrefix + href} className="group relative">
        <Link
          href={href}
          onClick={() => setOpen(false)}
          title={collapsed ? label : undefined}
          className={cn(
            "relative flex items-center gap-2.5 rounded transition-colors duration-150",
            collapsed ? "justify-center px-1.5 py-2" : "px-3 py-1.5 pr-8",
            active
              ? "text-[hsl(var(--fg-primary))] font-medium bg-[hsl(var(--bg-page))]"
              : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--bg-page)/0.6)]",
          )}
        >
          {active && (
            <span className="absolute left-0 top-1/2 -translate-y-1/2 h-4 w-0.5 rounded-full bg-[hsl(var(--accent-base))]" />
          )}
          <Icon className="h-3.5 w-3.5 shrink-0" />
          {!collapsed && <span className="text-sm">{label}</span>}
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
          "dense flex w-full items-center justify-between px-3 pt-3 pb-1 font-mono text-[10px] uppercase tracking-[0.16em] text-[hsl(var(--fg-dim))]",
          foldable ? "hover:text-[hsl(var(--fg-secondary))]" : "cursor-default",
        )}
      >
        <span>{name}</span>
        {foldable && (
          <ChevronDown
            className={cn("h-3 w-3 transition-transform", folded.includes(name) && "-rotate-90")}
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
          "md:flex md:flex-col md:border-r md:relative md:transition-all md:duration-200",
          sidebarWidth,
          open
            ? "fixed top-0 left-0 z-50 flex h-screen w-64 flex-col border-r"
            : "hidden md:flex",
        )}
      >
        {/* Logo / brand + collapse toggle (desktop) */}
        <div className="hidden md:flex items-center justify-between p-4 pb-3">
          <Link
            href="/"
            className={cn(
              "font-mono text-xs font-medium tracking-[0.18em] text-[hsl(var(--fg-secondary))] uppercase",
              collapsed && "mx-auto",
            )}
          >
            {collapsed ? "C" : "Console"}
          </Link>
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

        {/* Quick jump trigger */}
        <div className="px-2">
          <button
            onClick={() => {
              setOpen(false);
              setPaletteOpen(true);
            }}
            title={collapsed ? "Quick jump (Ctrl+K)" : undefined}
            className={cn(
              "dense flex w-full items-center gap-2 rounded border border-[hsl(var(--border-default))] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--fg-dim))] transition-colors",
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

        {/* Nav items */}
        <nav className="flex flex-1 flex-col gap-0.5 px-2 pt-1 overflow-y-auto">
          {pinnedItems.length > 0 && (
            <>
              {sectionLabel("Pinned", false)}
              {pinnedItems.map((item) => renderLink(item, "pin-"))}
            </>
          )}
          {groups.map((g) => (
            <div key={g.name} className="flex flex-col gap-0.5">
              {sectionLabel(g.name, true)}
              {(collapsed || !folded.includes(g.name) || g.items.some((i) => isActive(path, i.href))) &&
                g.items
                  .filter((i) => collapsed || !folded.includes(g.name) || isActive(path, i.href))
                  .map((item) => renderLink(item, ""))}
            </div>
          ))}
        </nav>

        {/* Bottom: theme toggle + Hermes status */}
        <div className={cn("border-t border-[hsl(var(--border-default))] py-3 mt-2 space-y-2", collapsed ? "px-2" : "px-3")}>
          <ThemeToggle className="w-full justify-center" />
          <div className={cn("flex items-center gap-2", collapsed ? "justify-center px-0" : "px-1")}>
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full shrink-0",
                hermesUp === null
                  ? "bg-[hsl(var(--fg-dim))]"
                  : hermesUp
                    ? "bg-[hsl(var(--status-ok))] status-pulsing"
                    : "bg-[hsl(var(--status-err))]",
              )}
            />
            {!collapsed && (
              <span className="font-mono text-[10px] text-[hsl(var(--fg-dim))] truncate">
                {hermesUp === null ? "checking…" : hermesUp ? "hermes" : "hermes offline"}
              </span>
            )}
          </div>
          {!collapsed && model && (
            <div className="ml-3.5 font-mono text-[10px] text-[hsl(var(--fg-dim))] truncate px-1">
              {model}
            </div>
          )}
        </div>
      </aside>

      {paletteOpen && (
        <QuickJump pins={pins} onClose={() => setPaletteOpen(false)} />
      )}
    </>
  );
}

function QuickJump({ pins, onClose }: { pins: string[]; onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const results = useMemo(() => {
    const term = q.trim().toLowerCase();
    const scored = groups.flatMap((g) =>
      g.items.map((i) => {
        const label = i.label.toLowerCase();
        let score = -1;
        if (!term) score = pins.includes(i.href) ? 2 : 1;
        else if (label.startsWith(term)) score = 4;
        else if (label.includes(term)) score = 3;
        else if ((i.keywords ?? "").includes(term) || g.name.toLowerCase().includes(term)) score = 2;
        return { item: i, group: g.name, score };
      }),
    );
    return scored.filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
  }, [q, pins]);

  useEffect(() => setSel(0), [q]);

  const go = useCallback(
    (href: string) => {
      onClose();
      router.push(href);
    },
    [onClose, router],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === "Enter" && results[sel]) {
      e.preventDefault();
      go(results[sel].item.href);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-[hsl(var(--bg-page)/0.7)] backdrop-blur-sm pt-[15vh] px-4"
      onClick={onClose}
    >
      <div
        className="dense w-full max-w-md overflow-hidden rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[hsl(var(--border-default))] px-3 py-2.5">
          <Search className="h-4 w-4 text-[hsl(var(--fg-dim))]" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Jump to a page…"
            className="flex-1 bg-transparent text-sm text-[hsl(var(--fg-primary))] outline-none placeholder:text-[hsl(var(--fg-dim))]"
          />
          <kbd className="font-mono text-[10px] text-[hsl(var(--fg-dim))]">Esc</kbd>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto py-1">
          {results.length === 0 && (
            <li className="px-3 py-3 text-sm text-[hsl(var(--fg-dim))]">No page matches “{q}”.</li>
          )}
          {results.map(({ item, group }, idx) => {
            const Icon = item.icon;
            return (
              <li key={item.href}>
                <button
                  onMouseEnter={() => setSel(idx)}
                  onClick={() => go(item.href)}
                  className={cn(
                    "flex w-full items-center gap-3 px-3 py-2 text-left text-sm",
                    idx === sel
                      ? "bg-[hsl(var(--bg-page))] text-[hsl(var(--fg-primary))]"
                      : "text-[hsl(var(--fg-secondary))]",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="flex-1">{item.label}</span>
                  {pins.includes(item.href) && (
                    <Star className="h-3 w-3 fill-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]" />
                  )}
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[hsl(var(--fg-dim))]">
                    {group}
                  </span>
                  {idx === sel && <CornerDownLeft className="h-3 w-3 text-[hsl(var(--fg-dim))]" />}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
