"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowUp, CalendarCheck, ImagePlus, Inbox, Orbit, Search, Sparkles, Wrench } from "lucide-react";

/** Today's command bar: anything typed here opens Chat with that message already sent. */
export function AskBar({ agent }: { agent: string }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const ask = (text: string) => {
    const t = text.trim();
    if (t) router.push(`/chat?q=${encodeURIComponent(t)}`);
  };
  const chips: { icon: typeof Search; label: string; prompt?: string; href?: string }[] = [
    { icon: CalendarCheck, label: "Plan my day", prompt: "What's on my plate today? Put it in priority order." },
    { icon: Inbox, label: "Triage inbox", prompt: "Go through my inbox and tell me what needs a reply." },
    { icon: Sparkles, label: "Run standup", prompt: "Run my standup for today." },
    { icon: Search, label: "Research", prompt: "Research my top competitor and cite your sources." },
    { icon: ImagePlus, label: "Send a photo", href: "/chat?attach=1" },
    { icon: Wrench, label: "Find a skill", href: "/tools" },
  ];
  return (
    <div className="mt-6 max-w-3xl">
      <form
        onSubmit={(e) => { e.preventDefault(); ask(q); }}
        className="dense group flex items-center gap-2 rounded-2xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-surface))] p-2 pl-4 shadow-[0_20px_50px_-25px_hsl(var(--accent-base)/0.6)] transition-colors focus-within:border-[hsl(var(--accent-base)/0.7)] focus-within:shadow-[0_0_0_4px_hsl(var(--accent-base)/0.15),0_20px_50px_-25px_hsl(var(--accent-base)/0.7)]"
      >
        <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-[hsl(var(--accent-base))] to-[hsl(var(--accent-glow))]">
          <Orbit className="h-4 w-4 text-white" />
        </span>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Ask ${agent} to do something…`}
          aria-label={`Ask ${agent}`}
          className="min-w-0 flex-1 bg-transparent py-2 text-base text-[hsl(var(--fg-primary))] outline-none placeholder:text-[hsl(var(--fg-dim))]"
        />
        <button
          type="submit"
          disabled={!q.trim()}
          aria-label="Send"
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[hsl(var(--accent-base))] text-white transition-opacity hover:opacity-90 disabled:opacity-30"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      </form>
      <div className="dense mt-3 flex flex-wrap gap-2">
        {chips.map(({ icon: Icon, label, prompt, href }) => (
          <button
            key={label}
            type="button"
            onClick={() => (href ? router.push(href) : ask(prompt!))}
            className="flex items-center gap-1.5 rounded-full border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] px-3 py-1.5 text-xs text-[hsl(var(--fg-secondary))] transition-colors hover:border-[hsl(var(--accent-base)/0.5)] hover:text-[hsl(var(--fg-primary))]"
          >
            <Icon className="h-3.5 w-3.5 text-[hsl(var(--accent-base))]" />
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
