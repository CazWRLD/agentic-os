import { Flame } from "lucide-react";
import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { HabitsView } from "@/components/habits/habits-view";

export const dynamic = "force-dynamic";

export default function HabitsPage() {
  const name = getConfig().agent_name;
  const agent = name && name !== "your assistant" ? name : "Celeste";
  return (
    <div className="container mx-auto max-w-5xl px-4 py-6">
      <header className="mb-4">
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <Flame className="h-5 w-5 text-orange-400" /> Habits
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-[hsl(var(--fg-dim))]">
          What you&apos;re building and what you&apos;re breaking. Log it here or just tell {agent}; she brings it up in the morning brief.
          Everything stays on this PC.
        </p>
      </header>
      <HabitsView token={getOrCreateToken()} agent={agent} />
    </div>
  );
}
