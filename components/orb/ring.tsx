/**
 * The assistant's HUD ring, shared by the Brain view and the floating orb.
 * Pure SVG + CSS animation; the letters come from the configured agent name.
 */

/** Each brain gets its own skin: index into BRAIN_THEMES by model family. */
export function themeForModel(model: string): number {
  const m = model.toLowerCase();
  if (m.includes("fable")) return 1;
  if (m.includes("grok") || m.includes("gemini")) return 2;
  if (m.includes("sonnet") || m.includes("haiku") || m.includes("gpt")) return 3;
  return 0;
}

/** "claude-opus-5-5" → "OPUS 5.5"; Ollama tags → "QWEN3.5 9B · LOCAL". */
export function modelLabel(rawModel: string): string {
  // Ollama tags look like "qwen3.5:9b-64k" or "huihui_ai/qwen3.5-abliterated:9b-64k"; cloud ids don't carry a ":size".
  // Cloud ids can carry a ":free" or ":US" route tag; a local tag's part after ":" is a size ("9b", "9b-64k", "latest").
  const localBrain = /^[\w./-]+:(\d+(\.\d+)?b|latest)[\w.-]*$/i.test(rawModel);
  const uncensored = /abliterat|uncensor/i.test(rawModel);
  return localBrain
    ? `${rawModel.replace(/-64k$/i, "").replace(/^[\w-]+\//, "").replace(/-abliterated/i, "").replace(":", " ").toUpperCase()} · LOCAL${uncensored ? " · UNCENSORED" : ""}`
    : /^abliterated-model/i.test(rawModel)
      ? `${{ "abliterated-model-large-flash": "DEEPSEEK V4.1 FLASH", "abliterated-model-large-v2": "GLM-5.3" }[rawModel.toLowerCase()] ?? "ABLITERATED"} · UNCENSORED`
      : rawModel.replace(/^[a-z-]+\//, "").replace(/^claude-/, "").replace(/-(\d)-(\d)$/, " $1.$2").toUpperCase();
}

export function Ring({ accent, glow, name, active, size = 136, alert }: {
  accent: string; glow: string; name: string; active: boolean; size?: number;
  /** Optional ring colour override, e.g. red while the mic is listening. */
  alert?: string;
}) {
  // Strip dots/spaces first so a name saved as "C.E.L.E.S.T.E." doesn't render as "C...E...".
  const letters = name.toUpperCase().replace(/[^A-Z0-9]/g, "").split("").join(".") + ".";
  const ticks = Array.from({ length: 60 }, (_, i) => i);
  const c = alert ?? accent;
  return (
    <div className="relative" style={{ width: size, height: size, filter: `drop-shadow(0 0 ${Math.round(size / 10)}px ${glow})` }}>
      <svg viewBox="0 0 200 200" className="absolute inset-0 h-full w-full" style={{ animation: `aos-ring-spin ${active ? 8 : 24}s linear infinite` }}>
        {ticks.map((i) => {
          const a = (i / 60) * Math.PI * 2;
          const r1 = 94, r2 = i % 5 === 0 ? 84 : 89;
          // Rounded so server and browser print the same numbers (avoids a hydration mismatch).
          const p = (n: number) => Math.round(n * 100) / 100;
          return <line key={i} x1={p(100 + r1 * Math.cos(a))} y1={p(100 + r1 * Math.sin(a))} x2={p(100 + r2 * Math.cos(a))} y2={p(100 + r2 * Math.sin(a))} stroke={c} strokeOpacity={0.7} strokeWidth={1.2} />;
        })}
      </svg>
      <svg viewBox="0 0 200 200" className="absolute inset-0 h-full w-full" style={{ animation: `aos-ring-spin ${active ? 5 : 14}s linear infinite reverse` }}>
        <circle cx="100" cy="100" r="76" fill="none" stroke={c} strokeOpacity={0.25} strokeWidth="6" />
        <circle cx="100" cy="100" r="76" fill="none" stroke="#f5b82e" strokeWidth="6" strokeDasharray="90 388" strokeLinecap="round" />
        <circle cx="100" cy="100" r="76" fill="none" stroke={c} strokeWidth="6" strokeDasharray="60 418" strokeDashoffset="-200" strokeLinecap="round" />
      </svg>
      <div className="absolute inset-[30%] flex items-center justify-center rounded-full"
        style={{ background: `radial-gradient(circle, ${c}55 0%, ${c}22 55%, transparent 72%)`, border: `1.5px solid ${c}`, animation: active ? "aos-ring-pulse 1.6s ease-in-out infinite" : undefined }}>
        {size >= 90 && (
          <span className="font-[family-name:var(--font-mono)] font-bold tracking-[0.2em]" style={{ color: "#d1fae5", fontSize: Math.max(7, Math.round(size / 15)) }}>{letters}</span>
        )}
      </div>
      <style>{`@keyframes aos-ring-spin { to { transform: rotate(360deg) } } @keyframes aos-ring-pulse { 50% { opacity: .65 } }`}</style>
    </div>
  );
}
