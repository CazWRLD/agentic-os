import { Clapperboard } from "lucide-react";
import { getOrCreateToken } from "@/lib/auth";
import { MediaLab } from "@/components/media/media-lab";

export const dynamic = "force-dynamic";

export default function MediaPage() {
  return (
    <div className="container mx-auto max-w-6xl px-4 py-6">
      <header className="mb-5">
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <Clapperboard className="h-5 w-5 text-fuchsia-400" /> Media Lab
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-[hsl(var(--fg-dim))]">
          Drop in an image or a video and get it broken down: what&apos;s in it, the text, the style, a shot-by-shot
          timeline for video, and a prompt to recreate it. Files stay on this machine.
        </p>
      </header>
      <MediaLab token={getOrCreateToken()} />
    </div>
  );
}
