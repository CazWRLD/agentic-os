import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { BusinessMapPage } from "@/components/maps/business-map";

export const dynamic = "force-dynamic";

export default function MapPage() {
  return <BusinessMapPage token={getOrCreateToken()} agent={getConfig().agent_name || "Celeste"} />;
}
