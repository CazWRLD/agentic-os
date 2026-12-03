import { ProjectsApp } from "@/components/projects/projects-app";
import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default function ProjectsPage() {
  return <ProjectsApp token={getOrCreateToken()} agent={getConfig().agent_name || "your assistant"} />;
}
