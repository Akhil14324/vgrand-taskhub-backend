const { runDue } = require('../services/reviewNotifications');

// Pending reviews: announce any that has not been, and remind its reviewers every 5 hours until someone decides.
// The 5 hours are counted in the database, so this only has to look often; a restart loses nothing. It looks every
// minute, so a reminder goes out within a minute of its time.
const INTERVAL_MS = 60 * 1000;
const FIRST_AFTER_MS = 10 * 1000;

function scheduleReviewReminders() {
  let running = false;
  const pass = async () => {
    if (running) return; // a slow pass is not overlapped
    running = true;
    try {
      await runDue();
    } catch (err) {
      console.error('[review-reminders] pass failed, will retry:', err.message);
    } finally {
      running = false;
    }
  };
  setTimeout(pass, FIRST_AFTER_MS).unref?.();
  return setInterval(pass, INTERVAL_MS);
}

module.exports = { scheduleReviewReminders };
