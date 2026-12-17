import { getOrCreateToken } from "@/lib/auth";
import { PageHeader } from "@/components/page-header";
import { SpendView } from "@/components/spend/spend-view";

export const dynamic = "force-dynamic";

export default function SpendPage() {
  return (
    <div className="container mx-auto max-w-6xl px-4 py-6">
      <PageHeader
        kicker="Usage · from the local session log"
        title="Spend"
        sub="What the assistant's sessions would cost at list price, by day, model and session. Read from Hermes on this PC; nothing is billed or sent."
      />
      <SpendView token={getOrCreateToken()} />
    </div>
  );
}
