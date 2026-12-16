import { LifeBuoy } from "lucide-react";
import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { BackupsPanel } from "@/components/backups/backups-panel";

export const dynamic = "force-dynamic";

export default function BackupsPage() {
  const name = getConfig().agent_name;
  const agent = name && name !== "your assistant" ? name : "Celeste";
  return (
    <div className="container mx-auto max-w-4xl px-4 py-6">
      <header className="mb-4">
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <LifeBuoy className="h-5 w-5 text-[hsl(var(--accent-base))]" /> Model backups
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-[hsl(var(--fg-dim))]">
          The model {agent} thinks with and every backup she falls back to, in order, with what works right now.
          Fix a broken one step by step: sign in through your browser where the provider allows it, or paste a key that is
          checked before it is saved. Every change to the settings file keeps a backup first.
        </p>
      </header>
      <BackupsPanel token={getOrCreateToken()} agent={agent} />
    </div>
  );
}
