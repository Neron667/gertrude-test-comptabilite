-- Schéma de départ minimal (tables créées avant les migrations versionnées), pour une démo locale.
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY, username VARCHAR(100) NOT NULL UNIQUE, password TEXT, email VARCHAR(255),
  full_name VARCHAR(200), phone VARCHAR(50), role VARCHAR(30) NOT NULL DEFAULT 'user', created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS billets (
  id SERIAL PRIMARY KEY, nom VARCHAR(120) NOT NULL, prix NUMERIC(10,2) NOT NULL DEFAULT 0, description TEXT,
  actif BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS billets_emis (
  id SERIAL PRIMARY KEY, billet_id INTEGER REFERENCES billets(id), user_id INTEGER, code_unique VARCHAR(120), pdf_path TEXT,
  utilise BOOLEAN NOT NULL DEFAULT false, utilise_date TIMESTAMP, stripe_session_id VARCHAR(255), created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS billets_utilisateurs (
  id SERIAL PRIMARY KEY, billet_id INTEGER, user_id INTEGER, utilise BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS artistes (
  id SERIAL PRIMARY KEY, nom VARCHAR(200), heure_passage VARCHAR(20), photo TEXT, photo_back TEXT
);
