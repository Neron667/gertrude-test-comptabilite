-- Migration 004 — Ajout de la colonne photo_gallery dans la table billets
-- Permet de choisir la galerie de photos utilisée pour le fond du ticket PDF
-- Valeurs possibles : 'normal_ticket', 'student_ticket', ou NULL (wallpaper.jpg par défaut)

ALTER TABLE billets ADD COLUMN IF NOT EXISTS photo_gallery VARCHAR(100);
