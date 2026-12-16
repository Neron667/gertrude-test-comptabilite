-- Éditions du festival : chaque type de billet, code promo et artiste appartient à une édition.
CREATE TABLE IF NOT EXISTS editions (
    id         SERIAL PRIMARY KEY,
    nom        VARCHAR(120) NOT NULL,
    annee      INTEGER NOT NULL,
    date_event DATE,
    lieu       VARCHAR(160),
    courante   BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS editions_une_seule_courante ON editions (courante) WHERE courante;

INSERT INTO editions (nom, annee, date_event, lieu, courante)
SELECT 'Gertrude Festival 2026', 2026, DATE '2026-06-27', 'Rhode-Saint-Genèse', true
WHERE NOT EXISTS (SELECT 1 FROM editions);

ALTER TABLE billets ADD COLUMN IF NOT EXISTS edition_id INTEGER REFERENCES editions(id);
ALTER TABLE billets ADD COLUMN IF NOT EXISTS vente_debut TIMESTAMPTZ;
ALTER TABLE billets ADD COLUMN IF NOT EXISTS vente_fin TIMESTAMPTZ;
ALTER TABLE billets ADD COLUMN IF NOT EXISTS ordre INTEGER NOT NULL DEFAULT 0;
UPDATE billets SET edition_id = (SELECT id FROM editions WHERE courante) WHERE edition_id IS NULL;

ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS edition_id INTEGER REFERENCES editions(id);
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS billet_ids INTEGER[];
UPDATE promo_codes SET edition_id = (SELECT id FROM editions WHERE courante) WHERE edition_id IS NULL;

ALTER TABLE artistes ADD COLUMN IF NOT EXISTS edition_id INTEGER REFERENCES editions(id);
ALTER TABLE artistes ADD COLUMN IF NOT EXISTS publie BOOLEAN NOT NULL DEFAULT true;
UPDATE artistes SET edition_id = (SELECT id FROM editions WHERE courante) WHERE edition_id IS NULL;

-- Un remboursement n'efface plus le billet : le revenu passé reste vérifiable.
ALTER TABLE billets_emis ADD COLUMN IF NOT EXISTS rembourse_at TIMESTAMPTZ;
ALTER TABLE billets_emis ADD COLUMN IF NOT EXISTS rembourse_montant NUMERIC(10,2);
ALTER TABLE billets_emis ADD COLUMN IF NOT EXISTS stripe_refund_id VARCHAR(120);
ALTER TABLE billets_emis ADD COLUMN IF NOT EXISTS email VARCHAR(255);
ALTER TABLE billets_emis ADD COLUMN IF NOT EXISTS promo_code VARCHAR(80);
CREATE INDEX IF NOT EXISTS billets_emis_session_idx ON billets_emis (stripe_session_id);
CREATE INDEX IF NOT EXISTS billets_emis_billet_idx ON billets_emis (billet_id);

-- Double authentification (facultative, par compte).
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_recovery TEXT[];

-- Les inscriptions Google cochaient la newsletter sans le demander : consentement retiré une seule
-- fois, à l'ajout de la colonne, pour ne pas écraser un abonnement choisi ensuite depuis le compte.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'newsletter_maj'
    ) THEN
        ALTER TABLE users ADD COLUMN newsletter_maj TIMESTAMPTZ;
        UPDATE users SET newsletter = false WHERE password IS NULL AND google_id IS NOT NULL;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS invitations (
    id         SERIAL PRIMARY KEY,
    email      VARCHAR(255) NOT NULL,
    role       VARCHAR(30) NOT NULL,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    created_by VARCHAR(120),
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS email_campagnes (
    id         SERIAL PRIMARY KEY,
    sujet      VARCHAR(200) NOT NULL,
    segment    VARCHAR(40) NOT NULL,
    total      INTEGER NOT NULL DEFAULT 0,
    envoyes    INTEGER NOT NULL DEFAULT 0,
    echecs     INTEGER NOT NULL DEFAULT 0,
    statut     VARCHAR(20) NOT NULL DEFAULT 'en_cours',
    created_by VARCHAR(120),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
