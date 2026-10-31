CREATE TABLE IF NOT EXISTS telegram_bridge_indications (
  request_key TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'finished', 'waiting', 'expired')),
  generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer' AND generation BETWEEN 0 AND 9007199254740991),
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'typing')),
  began_at INTEGER NOT NULL CHECK (began_at >= 0),
  refreshed_at INTEGER NOT NULL CHECK (refreshed_at >= began_at),
  expires_at INTEGER NOT NULL CHECK (expires_at >= began_at)
);
