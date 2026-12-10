"use client";

import { useEffect } from "react";
import { useReportWebVitals } from "next/web-vitals";

// How fast this page load was, as the browser measured it (lib/vitals.ts, ADR-071). The
// metrics describe the page the app was opened on (later pages load inside it), read with the
// first metric. As the tab is hidden or closed they're kept in this browser, and offered on the
// next visit (10 s in, once that page's own reads are done); the server takes them when the
// database is awake anyway (204) and otherwise leaves them here for the visit after (202).
// Without storage (a private window), the report goes as a beacon and the server takes it
// only if the database is awake.

const KEY = "fc-vitals";
const MAX_KEPT = 50;
const OFFER_AFTER_MS = 10_000;

interface Report {
  route: string;
  /** When this page load started (ms): it names the load, so a report counts once. */
  at: number;
  /** The home-screen app, a phone's browser, or a desktop (lib/vitals.ts DEVICES). */
  device: string;
  metrics: { name: string; value: number; rating: string }[];
}

/** Where this page runs: the home-screen app (standalone), a touch screen, or a desktop. */
function device(): string {
  const standalone =
    matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) return "app";
  return matchMedia("(pointer: coarse)").matches ? "phone" : "desktop";
}

let landing: string | null = null;
const metrics: Report["metrics"] = [];
let listening = false;

function kept(): Report[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? (list as Report[]) : [];
  } catch {
    return [];
  }
}

/** Keep (or, if the tab is hidden again later, update) this load's report. False: can't. */
function keep(report: Report): boolean {
  try {
    const list = kept().filter((r) => r.at !== report.at);
    list.push(report);
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX_KEPT)));
    return true;
  } catch {
    return false;
  }
}

function hidden() {
  if (!metrics.length) return;
  const report = {
    route: landing ?? "/",
    at: Math.round(performance.timeOrigin),
    device: device(),
    metrics,
  };
  if (keep(report)) return;
  const body = JSON.stringify({ reports: [report] });
  navigator.sendBeacon("/api/vitals", new Blob([body], { type: "application/json" }));
  metrics.splice(0);
}

/** Offer the kept reports; forget the ones the server stored. */
async function offer() {
  const reports = kept().filter((r) => r.at !== Math.round(performance.timeOrigin));
  if (!reports.length) return;
  const res = await fetch("/api/vitals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reports }),
  }).catch(() => null);
  if (res?.status !== 204) return;
  const sent = new Set(reports.map((r) => r.at));
  try {
    localStorage.setItem(KEY, JSON.stringify(kept().filter((r) => !sent.has(r.at))));
  } catch {}
}

export function WebVitals() {
  useReportWebVitals((m) => {
    if (!["TTFB", "FCP", "LCP", "INP", "CLS"].includes(m.name)) return;
    landing ??= location.pathname;
    const i = metrics.findIndex((x) => x.name === m.name);
    const entry = { name: m.name, value: m.value, rating: m.rating };
    if (i >= 0) metrics[i] = entry;
    else metrics.push(entry);
    if (listening) return;
    listening = true;
    addEventListener("visibilitychange", () => document.visibilityState === "hidden" && hidden());
    addEventListener("pagehide", hidden);
  });
  useEffect(() => {
    const t = setTimeout(offer, OFFER_AFTER_MS);
    return () => clearTimeout(t);
  }, []);
  return null;
}
