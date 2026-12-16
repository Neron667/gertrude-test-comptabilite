const db = require('../app.js');
const editions = require('../utils/editions');

// Sans option : ce que voit le public. Le panel demande toutes les fiches d'une édition.
module.exports.list = ({ editionId = editions.current().id, inclureBrouillons = false } = {}) => {
    return db.query(`
        SELECT id, nom, photo, photo_back, publie,
               TO_CHAR(heure_passage, 'HH24:MI') AS heure_passage
        FROM artistes
        WHERE edition_id = $1 AND ($2 OR publie)
        ORDER BY
            CASE
                WHEN EXTRACT(HOUR FROM heure_passage) < 6 THEN EXTRACT(HOUR FROM heure_passage) + 24
                ELSE EXTRACT(HOUR FROM heure_passage)
            END,
            EXTRACT(MINUTE FROM heure_passage)
    `, [editionId, inclureBrouillons])
    .then(result => result.rows)
    .catch(error => {
        console.error('❌ Erreur lors de l\'exécution de la requête SQL:', error);
        throw error;
    });
};

module.exports.add = ({ nom, heure_passage, photo, photo_back, publie = true }) => {
    const query = `
        INSERT INTO artistes (nom, heure_passage, photo, photo_back, publie, edition_id)
        VALUES ($1, $2, $3, $4, $5, $6)
    `;
    const values = [nom, heure_passage, photo, photo_back, publie, editions.current().id];
    return db.query(query, values)
        .catch(error => {
            console.error('❌ Erreur lors de l\'ajout d\'un artiste:', error);
            throw error;
        });
};

// Modifications limitées à l'édition courante : retournent le nombre de lignes touchées
module.exports.setPublie = (id, publie) => db.query(
    'UPDATE artistes SET publie = $2 WHERE id = $1 AND edition_id = $3', [id, publie, editions.current().id]
).then(r => r.rowCount);

module.exports.update = ({ id, nom, heure_passage, photo, photo_back }) => {
    const sets = ['nom = $3', 'heure_passage = $4'];
    const values = [id, editions.current().id, nom, heure_passage];
    if (photo)      { sets.push(`photo = $${values.length + 1}`);      values.push(photo); }
    if (photo_back) { sets.push(`photo_back = $${values.length + 1}`); values.push(photo_back); }
    return db.query(`UPDATE artistes SET ${sets.join(', ')} WHERE id = $1 AND edition_id = $2`, values)
        .then(r => r.rowCount)
        .catch(error => { console.error('❌ Erreur update artiste:', error); throw error; });
};

module.exports.delete = (id) => {
    return db.query('DELETE FROM artistes WHERE id = $1 AND edition_id = $2', [id, editions.current().id])
        .then(r => r.rowCount)
        .catch(error => { console.error('❌ Erreur suppression artiste:', error); throw error; });
};
