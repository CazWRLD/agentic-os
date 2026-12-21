import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { listPolishes, stepHtml } from "@/lib/polish/store";
import { PolishHome, type HomeItem } from "@/components/polish/home";

export const dynamic = "force-dynamic";

export default function PolishPage() {
  const items: HomeItem[] = listPolishes().map((p, i) => {
    const last = p.steps.length - 1;
    // Pictures of the newest ones only: each is two whole pages.
    const pages = i < 12 && last >= 0 ? { before: stepHtml(p.id, 0), after: stepHtml(p.id, last) } : {};
    return { id: p.id, title: p.title, steps: Math.max(0, last), width: p.width, height: p.height, shot: !!p.source.image, ...pages };
  });
  return <PolishHome token={getOrCreateToken()} agent={getConfig().agent_name || "Celeste"} items={items} />;
}
