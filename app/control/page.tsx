import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { PageHeader } from "@/components/page-header";
import { ControlRoom } from "@/components/control/control-room";

export const dynamic = "force-dynamic";

export default function ControlPage() {
  const agent = getConfig().agent_name || "Celeste";
  return (
    <div className="container mx-auto max-w-6xl px-4 py-6">
      <PageHeader
        kicker="Operator mode"
        title="Control room"
        sub={<>Who&apos;s doing what, whether everything {agent} leans on is up, and what it&apos;s costing. Ctrl 5 brings you here.</>}
      />
      <ControlRoom token={getOrCreateToken()} agent={agent} />
    </div>
  );
}
