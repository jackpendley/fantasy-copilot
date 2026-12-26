// A server component that imports a value (not a component or a type) from a "use client" module
// gets a client reference, not the value: `DRAFT_SORTS.includes` threw on Players → Draft (Dec 25).
// Vitest ignores "use client", so only a static check catches it. Shared constants belong in a
// plain module (lib/free-agents.ts is the pattern).

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) return [];
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

const isClient = (src: string) => /^\s*(\/\/[^\n]*\n\s*)*["']use client["']/.test(src);

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(ROOT, spec.slice(2))
    : spec.startsWith(".")
      ? resolve(dirname(from), spec)
      : null;
  if (!base) return null;
  for (const p of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ])
    try {
      if (statSync(p).isFile()) return p;
    } catch {}
  return null;
}

describe("client boundary", () => {
  it("server files import only components and types from 'use client' modules", () => {
    const all = [
      ...files(join(ROOT, "app")),
      ...files(join(ROOT, "components")),
      ...files(join(ROOT, "lib")),
    ];
    const bad: string[] = [];
    for (const file of all) {
      const src = readFileSync(file, "utf8");
      if (isClient(src)) continue;
      for (const [, typeOnly, names = "", spec = ""] of src.matchAll(
        /import\s+(type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["']/g,
      )) {
        if (typeOnly) continue;
        const target = resolveImport(file, spec);
        if (!target || !isClient(readFileSync(target, "utf8"))) continue;
        const values = names
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s && !s.startsWith("type "))
          .map((s) => s.split(/\s+as\s+/)[0] ?? s)
          .filter((name) => !/^[A-Z][a-z0-9]/.test(name)); // PascalCase: a component
        for (const v of values) bad.push(`${relative(ROOT, file)}: ${v} from ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
