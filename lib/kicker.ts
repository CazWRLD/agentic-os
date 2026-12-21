/** The "// group / page" eyebrow over a page title, from its path (components/page-kicker.tsx). */
const GROUP: Record<string, string> = {
  today: "daily", habits: "daily", projects: "daily", inbox: "daily",
  memory: "brain", wiki: "brain", graph: "brain", journal: "brain", sources: "brain",
  skills: "work", sessions: "work", teardowns: "work", automations: "work", tools: "work",
  media: "media", library: "media", editor: "media", steer: "write",
  preview: "system", insights: "system", backups: "system", settings: "system",
};

export function kickerFor(path: string): string {
  const segs = path.split("/").filter(Boolean).slice(0, 2).map((s) => decodeURIComponent(s).toLowerCase());
  if (!segs.length) return "// daily / brain";
  const group = GROUP[segs[0]];
  return `// ${[group, ...segs].filter(Boolean).join(" / ")}`;
}
