import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono, Space_Mono, VT323 } from "next/font/google";
import "./globals.css";
import { APP_NAME } from "@/lib/brand";
import { Nav } from "@/components/nav";
import { PageKicker } from "@/components/page-kicker";
import { TopBar } from "@/components/top-bar";
import { SystemBanner } from "@/components/system-banner";
import { ThemeProvider } from "@/components/theme-provider";
import { VoiceDock } from "@/components/voice/voice-dock";
import { TaskNotifier } from "@/components/task-notifier";
import { HabitReminders } from "@/components/habits/habit-reminders";
import { Autocorrect } from "@/components/autocorrect/autocorrect";
import { ChromeGate } from "@/components/chrome-gate";
import { SettingsSync } from "@/components/settings-sync";
import { OrbBridge } from "@/components/orb/orb-bridge";
import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { profileSkills } from "@/lib/hermes-profile";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const mono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
  weight: ["400", "500", "700"],
});

// The terminal themes (Phosphor, Amber): VT323 for titles and big numbers, Space Mono for text.
const spaceMono = Space_Mono({
  subsets: ["latin"],
  variable: "--font-space-mono",
  display: "swap",
  weight: ["400", "700"],
});

const vt323 = VT323({
  subsets: ["latin"],
  variable: "--font-vt323",
  display: "swap",
  weight: "400",
});

export const metadata: Metadata = {
  // The desktop app and the orb find the OS window by this title ending in "Dark Horse" (or the old "Agentic OS");
  // a side-by-side preview sets AOS_WINDOW_TITLE so it is never mistaken for the live one.
  title: process.env.AOS_WINDOW_TITLE || APP_NAME,
  description: "Your AI C-suite. On your machine. Yours to keep.",
  applicationName: APP_NAME,
  appleWebApp: { capable: true, title: APP_NAME, statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { themeColor: "#050a07" };

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${mono.variable} ${spaceMono.variable} ${vt323.variable}`}
      suppressHydrationWarning
    >
      <body className="min-h-screen antialiased font-sans">
        <ThemeProvider>
          <ChromeGate
            nav={<Nav token={getOrCreateToken()} agent={getConfig().agent_name || "Celeste"} skills={profileSkills().map(({ name, suite, description }) => ({ name, suite, description: description.slice(0, 140) }))} />}
            top={<><TopBar agent={getConfig().agent_name || "Celeste"} token={getOrCreateToken()} /><SystemBanner token={getOrCreateToken()} /></>}
            docks={<>
              <VoiceDock token={getOrCreateToken()} agent={getConfig().agent_name || "Celeste"} />
              <TaskNotifier token={getOrCreateToken()} agent={getConfig().agent_name || "Celeste"} />
              <HabitReminders token={getOrCreateToken()} />
              <Autocorrect agent={getConfig().agent_name || "Celeste"} />
              <SettingsSync token={getOrCreateToken()} />
              <OrbBridge token={getOrCreateToken()} />
              <PageKicker />
            </>}
          >
            {children}
          </ChromeGate>
        </ThemeProvider>
      </body>
    </html>
  );
}
