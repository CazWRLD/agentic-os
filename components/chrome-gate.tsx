"use client";

import { usePathname } from "next/navigation";

/**
 * The Console's frame (side panel, top bar, banner, docks) around every page except
 * the floating orb (/orb), which lives in its own tiny window and shows only itself.
 */
export function ChromeGate({ nav, top, docks, children }: {
  nav: React.ReactNode; top: React.ReactNode; docks: React.ReactNode; children: React.ReactNode;
}) {
  const path = usePathname();
  if (path === "/orb") return <>{children}</>;
  return (
    <>
      <div className="flex min-h-screen flex-col md:flex-row">
        {nav}
        <main className="min-w-0 flex-1 overflow-x-clip flex flex-col">
          {top}
          <div className="flex-1">{children}</div>
        </main>
      </div>
      {docks}
    </>
  );
}
