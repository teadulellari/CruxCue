import type { LineRange } from "../git/staged-files";

/** Interval coverage without allocating one entry per source line. */
export function coversLineRanges(required: readonly LineRange[], available: readonly LineRange[]): boolean {
  const ordered = [...available].sort((a, b) => a.start - b.start);
  return required.every(range => {
    let cursor = range.start;
    for (const candidate of ordered) {
      if (candidate.end < cursor) continue;
      if (candidate.start > cursor) return false;
      cursor = Math.max(cursor, candidate.end + 1);
      if (cursor > range.end) return true;
    }
    return cursor > range.end;
  });
}
