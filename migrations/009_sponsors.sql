CREATE TABLE IF NOT EXISTS sponsors (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(200)  NOT NULL,
  logo_path   VARCHAR(500)  NOT NULL,
  since       VARCHAR(150)  NOT NULL DEFAULT 'Partenaire depuis la 1ʳᵉ édition (2025)',
  description TEXT          NOT NULL DEFAULT '',
  sort_order  INTEGER       DEFAULT 0,
  active      BOOLEAN       DEFAULT true,
  created_at  TIMESTAMPTZ   DEFAULT NOW()
);

