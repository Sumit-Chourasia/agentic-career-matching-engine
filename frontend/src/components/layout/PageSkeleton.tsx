import { Skeleton, SkeletonText } from "../ui/Skeleton";

/**
 * Generic page placeholder: used while a page's data loads, and as the Suspense fallback while a
 * lazily loaded page's code downloads. It lives in its own small module on purpose: importing
 * the fallback from the page module itself would pull the page back into the main bundle.
 */
export function PageSkeleton({ label = "Loading page…" }: { label?: string }) {
  return (
    <div className="space-y-6" aria-busy="true">
      <span className="sr-only" role="status">
        {label}
      </span>
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4 rounded-card border border-line bg-surface p-6 lg:col-span-2">
          <SkeletonText lines={5} />
        </div>
        <div className="space-y-4 rounded-card border border-line bg-surface p-6">
          <SkeletonText lines={3} />
        </div>
      </div>
    </div>
  );
}
