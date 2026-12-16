-- Signature électronique de documents PDF à distance.
-- Un document a plusieurs signataires ; chaque signataire a un lien personnel
-- (token) et un ou plusieurs encarts réservés, en coordonnées relatives à la
-- page affichée (0 à 1, origine en haut à gauche, rotation de la page incluse).
CREATE TABLE IF NOT EXISTS signature_documents (
  id                SERIAL PRIMARY KEY,
  titre             TEXT NOT NULL,
  message           TEXT,
  original_name     TEXT NOT NULL,
  original_sha256   TEXT NOT NULL,
  page_count        INTEGER NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'finalizing', 'completed', 'cancelled')),
  signed_file_name  TEXT,
  signed_sha256     TEXT,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by_name   TEXT,
  created_by_email  TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ NOT NULL,
  completed_at      TIMESTAMPTZ,
  cancelled_at      TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS signature_signers (
  id                SERIAL PRIMARY KEY,
  document_id       INTEGER NOT NULL REFERENCES signature_documents(id) ON DELETE CASCADE,
  position          INTEGER NOT NULL,
  name              TEXT NOT NULL,
  email             TEXT NOT NULL,
  token             TEXT NOT NULL UNIQUE,
  fields            JSONB NOT NULL,
  email_sent        BOOLEAN,
  email_sent_at     TIMESTAMPTZ,
  viewed_at         TIMESTAMPTZ,
  signed_at         TIMESTAMPTZ,
  signed_ip         TEXT,
  signed_user_agent TEXT,
  signature_method  TEXT CHECK (signature_method IN ('draw', 'type')),
  signature_png     BYTEA
);
CREATE INDEX IF NOT EXISTS idx_signature_signers_document ON signature_signers (document_id);
