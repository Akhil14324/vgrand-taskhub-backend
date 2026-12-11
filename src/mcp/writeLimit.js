// At most `max` write calls per person in a sliding `windowMs`. It counts every attempt, refused ones included, so a
// loop of failing calls cannot hammer the app either. Kept in memory, per server process.
function createWriteLimiter({ max = 60, windowMs = 15 * 60 * 1000, now = Date.now } = {}) {
  const hits = new Map();
  return {
    /** { ok: true } and the call is counted, or { ok: false, retryAfterSeconds } and it is not. */
    take(userId) {
      const t = now();
      const recent = (hits.get(userId) || []).filter((at) => at > t - windowMs);
      if (recent.length >= max) {
        hits.set(userId, recent);
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - t) / 1000)) };
      }
      recent.push(t);
      hits.set(userId, recent);
      if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((at) => at > t - windowMs)) hits.delete(k);
      return { ok: true };
    },
  };
}

module.exports = { createWriteLimiter };
