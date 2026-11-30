const { runFill, releaseDue } = require('../services/taskPool');

// Two timers: scheduled tasks are released every minute; the pool tops people up every 10 minutes (and a leader can
// press "Run now"). Both are safe to run on several servers at once: every item is claimed with a conditional update.
const RELEASE_MS = 60 * 1000;
const FILL_MS = 10 * 60 * 1000;

async function release() {
  try {
    await releaseDue();
  } catch (err) {
    console.error('[scheduled tasks] failed:', err.message);
  }
}

async function fill() {
  try {
    await runFill();
  } catch (err) {
    console.error('[task pool] failed:', err.message);
  }
}

function scheduleTaskPool() {
  setTimeout(release, 30 * 1000);
  setInterval(release, RELEASE_MS);
  setTimeout(fill, 2 * 60 * 1000);
  setInterval(fill, FILL_MS);
}

module.exports = { scheduleTaskPool, release, fill };
