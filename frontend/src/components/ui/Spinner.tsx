import { Loader2 } from "lucide-react";

import { cx } from "./cx";

/** Decorative spinner. The surrounding element must convey the busy state (aria-busy / role="status"). */
export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx("size-4 shrink-0 animate-spin", className)} aria-hidden="true" />;
}
