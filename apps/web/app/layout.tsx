import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Fantasy Copilot",
  description: "Lineups, matchups, roster moves and season odds for ESPN fantasy leagues",
  // An opaque status bar in the installed app, colored by theme-color (components/
  // theme-provider.tsx). "black-translucent" drew the page under the clock, where iOS blurred
  // it, and sized the screen short by the status bar while a page loaded, so the bottom tabs
  // sat ~62 pt too high (Jack's screenshot, Nov 9).
  appleWebApp: { capable: true, title: "Copilot", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0a0e16" },
    { media: "(prefers-color-scheme: light)", color: "#f6f7f9" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      {/* At least a screen and a status bar tall: a Home Screen app added before Nov 9 lays out
          short by the status bar while the page is shorter than that (a loading skeleton), and
          its bottom tabs rose with it. 100svh alone in the browser and newer installs (inset 0). */}
      <body className="flex min-h-[calc(100svh+env(safe-area-inset-top))] flex-col">
        <ThemeProvider>
          {children}
          <Toaster richColors position="top-center" />
        </ThemeProvider>
        {/* Vercel Speed Insights (free tier): page speed by route, to check our own Web Vitals
            against (ADR-071). Collects nothing until it's enabled for the project. */}
        <SpeedInsights />
      </body>
    </html>
  );
}
