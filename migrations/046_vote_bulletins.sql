-- Vérifiabilité des votes.
-- Chaque voix exprimée laisse un bulletin anonyme : un reçu aléatoire, connu du seul votant, et le
-- choix. Aucune colonne ne relie un bulletin à un membre ni à l'heure du vote. Après la clôture, les
-- membres voient la liste des bulletins et l'émargement : chacun retrouve son reçu et peut recompter.
-- À la clôture d'une résolution, puis de l'assemblée, une empreinte SHA-256 du registre est scellée.
CREATE TABLE IF NOT EXISTS vote_bulletins (
  resolution_id  INTEGER NOT NULL REFERENCES vote_resolutions(id) ON DELETE CASCADE,
  recu           TEXT NOT NULL,
  choix          TEXT NOT NULL,
  PRIMARY KEY (resolution_id, recu)
);

ALTER TABLE vote_resolutions ADD COLUMN IF NOT EXISTS empreinte TEXT;
ALTER TABLE vote_assemblees ADD COLUMN IF NOT EXISTS empreinte TEXT;

-- Bulletins et émargements ne se modifient ni ne se suppriment, même par une requête directe.
-- Seule la suppression de l'assemblée entière les emporte : la cascade arrive alors ici après la
-- disparition de l'assemblée, que la jointure ne trouve plus.
CREATE OR REPLACE FUNCTION vote_registre_fige() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM vote_resolutions r JOIN vote_assemblees a ON a.id = r.assemblee_id
     WHERE r.id = OLD.resolution_id
  ) THEN
    RAISE EXCEPTION 'Registre de vote : modification interdite (résolution %)', OLD.resolution_id;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS vote_bulletins_fige ON vote_bulletins;
CREATE TRIGGER vote_bulletins_fige BEFORE UPDATE OR DELETE ON vote_bulletins
  FOR EACH ROW EXECUTE FUNCTION vote_registre_fige();

DROP TRIGGER IF EXISTS vote_emargements_fige ON vote_emargements;
CREATE TRIGGER vote_emargements_fige BEFORE UPDATE OR DELETE ON vote_emargements
  FOR EACH ROW EXECUTE FUNCTION vote_registre_fige();

-- Une résolution ouverte garde son texte et ses règles ; une résolution close le reste, et son
-- empreinte, une fois posée, ne change plus.
CREATE OR REPLACE FUNCTION vote_resolution_figee() RETURNS trigger AS $$
BEGIN
  IF OLD.empreinte IS NOT NULL AND NEW.empreinte IS DISTINCT FROM OLD.empreinte THEN
    RAISE EXCEPTION 'Résolution % : empreinte scellée', OLD.id;
  END IF;
  IF OLD.statut = 'close' AND NEW.statut <> 'close' THEN
    RAISE EXCEPTION 'Résolution % : vote clos', OLD.id;
  END IF;
  IF OLD.statut <> 'brouillon' AND (NEW.titre IS DISTINCT FROM OLD.titre OR NEW.secret IS DISTINCT FROM OLD.secret
      OR NEW.majorite IS DISTINCT FROM OLD.majorite OR NEW.assemblee_id IS DISTINCT FROM OLD.assemblee_id) THEN
    RAISE EXCEPTION 'Résolution % : vote déjà ouvert', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS vote_resolutions_figee ON vote_resolutions;
CREATE TRIGGER vote_resolutions_figee BEFORE UPDATE ON vote_resolutions
  FOR EACH ROW EXECUTE FUNCTION vote_resolution_figee();

CREATE OR REPLACE FUNCTION vote_assemblee_figee() RETURNS trigger AS $$
BEGIN
  IF OLD.empreinte IS NOT NULL AND NEW.empreinte IS DISTINCT FROM OLD.empreinte THEN
    RAISE EXCEPTION 'Assemblée % : empreinte scellée', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS vote_assemblees_figee ON vote_assemblees;
CREATE TRIGGER vote_assemblees_figee BEFORE UPDATE ON vote_assemblees
  FOR EACH ROW EXECUTE FUNCTION vote_assemblee_figee();
