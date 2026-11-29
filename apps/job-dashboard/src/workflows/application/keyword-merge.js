/**
 * Merges per-keyword search lists in round-robin order so every configured keyword keeps
 * leading candidates before detail-enrichment limits or step-result budgets apply.
 * Duplicates preserve their first-seen position.
 * @template {{ id: string }} T
 * @param {readonly (readonly T[])[]} lists
 * @returns {T[]}
 */
export function interleaveJobsByKeyword(lists) {
  /** @type {Map<string, T>} */
  const merged = new Map();
  const maxLength = lists.reduce((max, list) => Math.max(max, list.length), 0);
  for (let index = 0; index < maxLength; index += 1) {
    for (const list of lists) {
      const job = list[index];
      if (job && !merged.has(job.id)) {
        merged.set(job.id, job);
      }
    }
  }
  return [...merged.values()];
}
