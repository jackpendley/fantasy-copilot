// The Draft tab's sorts and filters (pure; shared by the page, which reads them from the URL, and
// the client table). Not in draft-table.tsx: a server page gets only client references from a
// "use client" module, not its values.

export const DRAFT_SORTS = ["ours", "pick", "actual", "diff", "redraft"] as const;
export type DraftSort = (typeof DRAFT_SORTS)[number];

export const DRAFT_FILTERS = ["top", "mine", "all"] as const;
export type DraftFilter = (typeof DRAFT_FILTERS)[number];
