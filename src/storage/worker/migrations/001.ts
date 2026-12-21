// Schema version 1 (architecture.md section 5): every table Phase 1 needs. The runner sets
// user_version and foreign_keys; this migration only creates tables.
import type { Db } from '../db'

export const SCHEMA_1 = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value) WITHOUT ROWID;

CREATE TABLE node (
  id          TEXT PRIMARY KEY,
  parent_id   TEXT REFERENCES node(id) ON DELETE CASCADE,
  ord         TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('folder','scene')),
  title       TEXT NOT NULL DEFAULT '',
  synopsis    TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'none'
              CHECK (status IN ('none','todo','draft','revised','done')),
  labels      TEXT NOT NULL DEFAULT '[]',
  words       INTEGER NOT NULL DEFAULT 0,
  chars       INTEGER NOT NULL DEFAULT 0,
  blocks      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  trashed_at  INTEGER
) WITHOUT ROWID;
CREATE INDEX node_parent ON node(parent_id, ord);

CREATE TABLE doc_state (
  scene_id TEXT PRIMARY KEY REFERENCES node(id) ON DELETE CASCADE,
  seq      INTEGER NOT NULL,
  state    BLOB NOT NULL
) WITHOUT ROWID;

CREATE TABLE doc_update (
  scene_id TEXT NOT NULL REFERENCES node(id) ON DELETE CASCADE,
  seq      INTEGER NOT NULL,
  at       INTEGER NOT NULL,
  bytes    BLOB NOT NULL,
  PRIMARY KEY (scene_id, seq)
) WITHOUT ROWID;

CREATE TABLE doc_text (
  id       INTEGER PRIMARY KEY,
  scene_id TEXT NOT NULL UNIQUE REFERENCES node(id) ON DELETE CASCADE,
  body     TEXT NOT NULL
);

CREATE TABLE snapshot (
  id         TEXT PRIMARY KEY,
  scene_id   TEXT NOT NULL REFERENCES node(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('manual','auto','pre-restore','pre-merge')),
  name       TEXT,
  words      INTEGER NOT NULL,
  bytes      INTEGER NOT NULL,
  state      BLOB NOT NULL
) WITHOUT ROWID;
CREATE INDEX snapshot_scene ON snapshot(scene_id, created_at);
CREATE INDEX snapshot_age ON snapshot(kind, created_at);

CREATE TABLE bookmark (
  id         TEXT PRIMARY KEY,
  scene_id   TEXT NOT NULL REFERENCES node(id) ON DELETE CASCADE,
  offset     INTEGER NOT NULL,
  label      TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE daily_words (
  day         TEXT PRIMARY KEY,
  start_words INTEGER NOT NULL,
  end_words   INTEGER NOT NULL
) WITHOUT ROWID;
`

export const OBJECTS_1 = [
	'meta',
	'node',
	'node_parent',
	'doc_state',
	'doc_update',
	'doc_text',
	'snapshot',
	'snapshot_scene',
	'snapshot_age',
	'bookmark',
	'daily_words',
]

export default async function migration001(db: Db): Promise<void> {
	await db.exec(SCHEMA_1)
}
