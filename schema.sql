-- Cloudflare D1 schema for Stronghold Protocol (卫戍协议) anonymous stats collection
-- Run locally:  wrangler d1 execute stronghold-sixdim-db --local --file=./schema.sql
-- Run remote:   wrangler d1 execute stronghold-sixdim-db --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS submissions (
  dedupe_hash TEXT PRIMARY KEY,
  total_games INTEGER NOT NULL,
  wins INTEGER NOT NULL,
  despair_clears INTEGER NOT NULL,
  ultimate_clears INTEGER NOT NULL,
  trophies INTEGER NOT NULL,
  likes INTEGER NOT NULL DEFAULT 0,
  win_rate REAL NOT NULL,
  avg_trophies REAL NOT NULL,
  high_diff_ratio REAL NOT NULL,
  eff_covenant REAL NOT NULL,
  eff_rescue REAL NOT NULL,
  eff_equip REAL NOT NULL,
  eff_economy REAL NOT NULL,
  eff_manpower REAL NOT NULL,
  eff_boss REAL NOT NULL,
  raw_dims_json TEXT NOT NULL,
  input_source TEXT NOT NULL DEFAULT 'manual',
  ip_hash TEXT NOT NULL DEFAULT '',
  stat_fingerprint TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_submissions_updated_at ON submissions(updated_at);
CREATE INDEX IF NOT EXISTS idx_submissions_ip_updated ON submissions(ip_hash, updated_at);
CREATE INDEX IF NOT EXISTS idx_submissions_fingerprint ON submissions(stat_fingerprint);
