import { Wrench } from "lucide-react";
import { ToolFinder } from "@/components/tools/tool-finder";
import { profileInfo, profileSkills } from "@/lib/hermes-profile";

export const dynamic = "force-dynamic";

const BUILTIN: [string, string][] = [
  ["terminal", "Run commands on this machine"],
  ["file", "Read and write files"],
  ["browser", "Drive a real browser"],
  ["vision", "Look at screenshots and images"],
  ["web_search", "Search the web"],
  ["web_extract", "Read a page as text"],
  ["code_execution", "Run code in a sandbox"],
  ["delegation", "Hand work to sub-agents"],
  ["memory", "Remember facts across sessions"],
  ["cronjob", "Schedule recurring runs"],
  ["tts", "Speak replies out loud"],
  ["session_search", "Search past conversations"],
];

/** "Tool armory": what the assistant can reach, read from its Hermes profile, with a finder. Read-only. */
export default function ToolsPage() {
  const info = profileInfo();
  const skills = profileSkills();
  return (
    <div className="min-h-full px-4 py-6">
      <div className="container mx-auto max-w-5xl space-y-6">
        <header>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Wrench className="h-5 w-5 text-[hsl(var(--accent-base))]" /> Tools
          </h1>
          <p className="mt-1 text-sm text-[hsl(var(--fg-dim))]">
            Everything your assistant can reach from the{" "}
            <span className="font-mono text-[hsl(var(--fg-secondary))]">{info.profile}</span> Hermes profile
            {info.model && <> · brain <span className="font-mono text-[hsl(var(--fg-secondary))]">{info.model}</span></>}.
            Add MCP servers with <code className="font-mono text-xs text-[hsl(var(--fg-secondary))]">hermes mcp add</code>.
          </p>
        </header>

        <ToolFinder mcp={info.mcp} builtin={BUILTIN} skills={skills} />
      </div>
    </div>
  );
}
