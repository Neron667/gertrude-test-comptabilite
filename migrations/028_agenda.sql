-- Réunions du panel. Le flux d'abonnement est public via un jeton (clé `agenda_token` de settings).
CREATE TABLE IF NOT EXISTS agenda_events (
  id           SERIAL PRIMARY KEY,
  titre        TEXT NOT NULL,
  debut        TIMESTAMPTZ NOT NULL,
  fin          TIMESTAMPTZ NOT NULL,
  journee      BOOLEAN NOT NULL DEFAULT false,
  lieu         TEXT,
  lien         TEXT,
  description  TEXT,
  sequence     INTEGER NOT NULL DEFAULT 0,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agenda_events_debut ON agenda_events (debut);
