-- Migration 005 — Rendre le nom de l'artiste optionnel
ALTER TABLE artistes ALTER COLUMN nom DROP NOT NULL;
