-- What has already been put into a day's Timebox from the last day's unfinished items, so nothing is added twice
-- (also when the person then removes it).
CREATE TABLE IF NOT EXISTS report_carry (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day          DATE NOT NULL,
  item_key     TEXT NOT NULL,
  carried_days INTEGER NOT NULL,
  PRIMARY KEY (user_id, day, item_key)
);
ALTER TABLE report_carry ENABLE ROW LEVEL SECURITY;
