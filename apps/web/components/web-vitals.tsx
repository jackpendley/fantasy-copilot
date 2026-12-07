"use client";

import { useReportWebVitals } from "next/web-vitals";

// How fast this page load was, as the browser measured it (lib/vitals.ts, ADR-071): the
// metrics are collected and sent once, as the tab is hidden or closed. They describe the
// page the app was opened on (later pages load inside it), read with the first metric.
let landing: string | null = null;
const metrics: { name: string; value: number; rating: string }[] = [];
let listening = false;

function send() {
  if (!metrics.length) return;
  const body = JSON.stringify({ route: landing ?? "/", metrics: metrics.splice(0) });
  navigator.sendBeacon("/api/vitals", new Blob([body], { type: "application/json" }));
}

export function WebVitals() {
  useReportWebVitals((m) => {
    if (!["TTFB", "FCP", "LCP", "INP", "CLS"].includes(m.name)) return;
    landing ??= location.pathname;
    metrics.push({ name: m.name, value: m.value, rating: m.rating });
    if (listening) return;
    listening = true;
    addEventListener("visibilitychange", () => document.visibilityState === "hidden" && send());
    addEventListener("pagehide", send);
  });
  return null;
}
