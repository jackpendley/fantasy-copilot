import { Skeleton } from "@/components/ui/skeleton";

// The tabs and header stay (settings/layout.tsx); tiles and charts hold their places.
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading performance" className="space-y-4">
      <Skeleton className="h-9 w-full" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      {Array.from({ length: 3 }, (_, i) => (
        <Skeleton key={i} className="h-72 rounded-xl" />
      ))}
    </div>
  );
}
