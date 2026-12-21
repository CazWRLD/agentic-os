import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { PolishView } from "@/components/polish/view";

export const dynamic = "force-dynamic";

export default async function PolishDetail({ params }: { params: Promise<{ id: string }> }) {
  return <PolishView id={(await params).id} token={getOrCreateToken()} agent={getConfig().agent_name || "Celeste"} />;
}
