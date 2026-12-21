import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { IdeaMapPage } from "@/components/maps/idea-map";

export const dynamic = "force-dynamic";

export default function IdeasPage() {
  return <IdeaMapPage token={getOrCreateToken()} agent={getConfig().agent_name || "Celeste"} />;
}
