-- Postes qui séparent ce que le bar mélangeait, pour que le simulateur de budget suive le journal :
-- la nourriture (frites, burgers) et ses achats, la reprise des boissons invendues, les ventes de
-- boissons hors festival, les sinistres (franchise, matériel cassé) et les cautions rendues.
-- R-VHF garde la rubrique du bar : reclasser une ancienne vente ne change pas l'état des recettes.
-- Rejouable : chaque poste n'est créé que s'il manque.
INSERT INTO compta_postes (code, libelle, sens, rubrique, ordre)
SELECT v.code, v.libelle, v.sens, v.rubrique, v.ordre FROM (VALUES
  ('R-REST', 'Nourriture (frites, burgers…)', 'recette', 'autres_recettes', 25),
  ('R-INVD', 'Reprise de boissons invendues', 'recette', 'autres_recettes', 27),
  ('R-VHF', 'Ventes de boissons hors festival', 'recette', 'autres_recettes', 28),
  ('D-REST', 'Achats de nourriture', 'depense', 'marchandises', 115),
  ('D-CAUT', 'Cautions rendues (cruches, gobelets)', 'depense', 'autres_depenses', 117),
  ('D-SINI', 'Sinistres (franchise, matériel cassé)', 'depense', 'autres_depenses', 285),
  ('D-RETR', 'Rétrocessions aux sponsors (cashback)', 'depense', 'autres_depenses', 287)
) AS v(code, libelle, sens, rubrique, ordre)
WHERE NOT EXISTS (SELECT 1 FROM compta_postes p WHERE p.code = v.code);

-- La nourriture suit le nombre de participants, comme le bar
UPDATE compta_postes SET variable = true WHERE code IN ('R-REST', 'D-REST') AND NOT variable
  AND NOT EXISTS (SELECT 1 FROM compta_parametres WHERE cle = 'postes_variables_052');
INSERT INTO compta_parametres (cle, valeur) VALUES ('postes_variables_052', 'oui') ON CONFLICT (cle) DO NOTHING;

-- Le bar ne compte plus que les boissons (libellés d'origine seulement : un nom changé par l'équipe reste)
UPDATE compta_postes SET libelle = 'Bar (boissons)' WHERE code = 'R-BAR' AND libelle = 'Bar et restauration';
UPDATE compta_postes SET libelle = 'Achats du bar (boissons)' WHERE code = 'D-BAR' AND libelle = 'Achats bar et restauration';
