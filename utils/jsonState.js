// Petits états du Security Center (bannissements, liste blanche, verrouillage d'urgence)
// gardés dans DATA_DIR : un redémarrage ou un redéploiement ne doit pas les effacer.
const fs   = require('fs');
const path = require('path');

const file = name => path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), `${name}.json`);

function read(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file(name), 'utf8'));
  } catch {
    return fallback;
  }
}

function write(name, data) {
  try {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), JSON.stringify(data));
  } catch (err) {
    console.error(`jsonState: écriture de ${name} impossible`, err.message);
  }
}

module.exports = { read, write };
