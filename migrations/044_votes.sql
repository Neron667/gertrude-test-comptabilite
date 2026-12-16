-- Votes des assemblées générales. Chaque membre vote par un lien personnel à jeton, sans compte.
-- Un vote secret ne garde aucun lien entre une personne et son choix : l'émargement dit qui a
-- voté, le décompte dit combien de voix pour chaque choix, sans ligne par bulletin.
CREATE TABLE IF NOT EXISTS vote_assemblees (
  id                SERIAL PRIMARY KEY,
  titre             TEXT NOT NULL,
  date_ag           TIMESTAMPTZ,
  lieu              TEXT,
  message           TEXT,
  max_procurations  INTEGER NOT NULL DEFAULT 1,
  cloturee_at       TIMESTAMPTZ,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by_name   TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vote_membres (
  id               SERIAL PRIMARY KEY,
  assemblee_id     INTEGER NOT NULL REFERENCES vote_assemblees(id) ON DELETE CASCADE,
  nom              TEXT NOT NULL,
  email            TEXT,
  token            TEXT NOT NULL UNIQUE,
  mandataire_id    INTEGER REFERENCES vote_membres(id) ON DELETE SET NULL,
  procuration_at   TIMESTAMPTZ,
  procuration_par  TEXT,
  email_sent       BOOLEAN,
  email_sent_at    TIMESTAMPTZ,
  viewed_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vote_membres_assemblee ON vote_membres (assemblee_id);
CREATE INDEX IF NOT EXISTS idx_vote_membres_mandataire ON vote_membres (mandataire_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_vote_membres_email ON vote_membres (assemblee_id, LOWER(email)) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS vote_resolutions (
  id            SERIAL PRIMARY KEY,
  assemblee_id  INTEGER NOT NULL REFERENCES vote_assemblees(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL DEFAULT 0,
  titre         TEXT NOT NULL,
  description   TEXT,
  secret        BOOLEAN NOT NULL DEFAULT true,
  majorite      TEXT NOT NULL DEFAULT 'simple',
  statut        TEXT NOT NULL DEFAULT 'brouillon',
  ouverte_at    TIMESTAMPTZ,
  close_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_vote_resolutions_assemblee ON vote_resolutions (assemblee_id, position);

-- choix n'est rempli que pour un vote nominatif ; vote_par désigne le mandataire qui a voté.
-- Un membre qui a voté ne se retire pas (routes/adminVotes.js) : la cascade ne sert qu'à la
-- suppression de l'assemblée entière.
CREATE TABLE IF NOT EXISTS vote_emargements (
  resolution_id  INTEGER NOT NULL REFERENCES vote_resolutions(id) ON DELETE CASCADE,
  membre_id      INTEGER NOT NULL REFERENCES vote_membres(id) ON DELETE CASCADE,
  vote_par       INTEGER REFERENCES vote_membres(id) ON DELETE SET NULL,
  choix          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (resolution_id, membre_id)
);
CREATE INDEX IF NOT EXISTS idx_vote_emargements_membre ON vote_emargements (membre_id);

CREATE TABLE IF NOT EXISTS vote_decomptes (
  resolution_id  INTEGER NOT NULL REFERENCES vote_resolutions(id) ON DELETE CASCADE,
  choix          TEXT NOT NULL,
  voix           INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (resolution_id, choix)
);
