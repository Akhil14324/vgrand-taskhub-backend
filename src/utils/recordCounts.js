/** Sent / not sent / unfinished counts over the last `n` calendar days ending on `today`. Pure. */
function countsFor(rows, today, n) {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - (n - 1) * 86400000).toISOString().slice(0, 10);
  const inside = rows.filter((r) => r.day >= from && r.day <= today);
  return {
    sent: inside.filter((r) => r.status === 'sent').length,
    missed: inside.filter((r) => r.status === 'missed').length,
    not_finished: inside.reduce((sum, r) => sum + r.items.filter((i) => !i.done).length, 0),
  };
}

module.exports = { countsFor };
