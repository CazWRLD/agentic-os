import { getOrCreateToken } from "@/lib/auth";
import { SteerLoader } from "@/components/steer/steer-loader";

export const dynamic = "force-dynamic";

export default function SteerPage() {
  return <SteerLoader token={getOrCreateToken()} />;
}
