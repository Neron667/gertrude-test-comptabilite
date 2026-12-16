const db = require('../app.js'); 

module.exports.create = async ({ username, password, email, full_name, phone, newsletter }) => {
    const query = `
        INSERT INTO users (username, password, email, full_name, phone, newsletter)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, username, email, role
    `;
    const values = [username, password, email, full_name, phone, newsletter !== false];
    const result = await db.query(query, values);
    return result.rows[0];
};


// Insensible à la casse : « Jules » et « jules » sont le même pseudo
module.exports.findByUsername = async (username) => {
    const result = await db.query(
        'SELECT * FROM users WHERE LOWER(username) = LOWER($1) ORDER BY (username = $1) DESC, id LIMIT 1',
        [username]
    );
    return result.rows[0] || null;
};

// Une adresse email désigne d'abord le compte qui la possède : un pseudo identique
// à l'adresse d'un autre ne doit pas détourner la connexion.
module.exports.findByUsernameOrEmail = async (login) => {
    const value = String(login || '').trim();
    if (value.includes('@')) {
        const byEmail = await module.exports.findByEmail(value);
        if (byEmail) return byEmail;
    }
    return module.exports.findByUsername(value);
};

module.exports.findByEmail = async (email) => {
    const result = await db.query(
        'SELECT * FROM users WHERE LOWER(email) = LOWER(TRIM($1)) ORDER BY id LIMIT 1',
        [email]
    );
    return result.rows[0] || null;
};

module.exports.updateProfile = async (id, { full_name, phone }) => {
    await db.query('UPDATE users SET full_name = $2, phone = $3 WHERE id = $1', [id, full_name, phone || null]);
};

module.exports.findById = async (id) => {
    const result = await db.query('SELECT * FROM users WHERE id = $1', [id]);
    return result.rows[0] || null;
};

module.exports.updatePassword = async (id, hashedPassword) => {
    await db.query('UPDATE users SET password = $1 WHERE id = $2', [hashedPassword, id]);
};

module.exports.deleteById = async (id) => {
    await db.query('DELETE FROM users WHERE id = $1', [id]);
};

// Les billets payés restent pour la comptabilité, détachés du compte ; les billets offerts partent avec lui
module.exports.deleteAccount = async (id) => {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `UPDATE billets_emis be
             SET beneficiaire = COALESCE(be.beneficiaire, u.full_name, u.username),
                 email = COALESCE(be.email, u.email),
                 user_id = NULL
             FROM users u
             WHERE be.user_id = u.id AND u.id = $1 AND be.stripe_session_id IS NOT NULL`,
            [id]
        );
        await client.query('DELETE FROM billets_emis WHERE user_id = $1', [id]);
        await client.query('DELETE FROM users WHERE id = $1', [id]);
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
};

module.exports.verifyEmail = async (id) => {
    await db.query('UPDATE users SET email_verified = true WHERE id = $1', [id]);
};

module.exports.updateEmail = async (id, email) => {
    await db.query('UPDATE users SET email = $1 WHERE id = $2', [email, id]);
};

module.exports.findByGoogleId = async (googleId) => {
    const result = await db.query('SELECT * FROM users WHERE google_id = $1', [googleId]);
    return result.rows[0] || null;
};

// Rattache un compte Google existant (par email) et marque l'email vérifié.
// Ne remplace l'avatar que s'il n'y en a pas déjà un (COALESCE).
// Un compte jamais vérifié a pu être pré-créé par un tiers avec cet email : il perd
// son mot de passe, ses jetons en attente et tout rôle d'équipe.
// Renvoie le compte à jour.
module.exports.linkGoogle = async (id, googleId, avatarUrl) => {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT email_verified FROM users WHERE id = $1 FOR UPDATE', [id]);
        if (rows[0] && !rows[0].email_verified) {
            await client.query(`UPDATE users SET password = NULL, role = 'user' WHERE id = $1`, [id]);
            await client.query('DELETE FROM email_tokens WHERE user_id = $1', [id]);
        }
        const result = await client.query(
            'UPDATE users SET google_id = $1, email_verified = true, avatar_url = COALESCE(avatar_url, $2) WHERE id = $3 RETURNING *',
            [googleId, avatarUrl || null, id]
        );
        await client.query('COMMIT');
        return result.rows[0] || null;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
};

// Met à jour la photo de profil
module.exports.updateAvatar = async (id, avatarUrl) => {
    await db.query('UPDATE users SET avatar_url = $1 WHERE id = $2', [avatarUrl || null, id]);
};

// Crée un compte issu de Google : pas de mot de passe, email déjà vérifié
module.exports.createOAuth = async ({ username, email, full_name, googleId, newsletter, avatarUrl }) => {
    const query = `
        INSERT INTO users (username, password, email, full_name, newsletter, google_id, email_verified, avatar_url)
        VALUES ($1, NULL, $2, $3, $4, $5, true, $6)
        RETURNING id, username, email, role, full_name, avatar_url
    `;
    const values = [username, email, full_name, newsletter !== false, googleId, avatarUrl || null];
    const result = await db.query(query, values);
    return result.rows[0];
};
// Change le rôle d'un compte sans jamais retirer le dernier administrateur. Les lignes
// administrateur sont verrouillées : deux rétrogradations simultanées ne vident pas le panel.
// Retourne 'ok', 'absent' ou 'dernier_admin'.
module.exports.setRole = async (id, role) => {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const { rows: admins } = await client.query(`SELECT id FROM users WHERE role = 'admin' FOR UPDATE`);
        const { rows: [target] } = await client.query('SELECT role FROM users WHERE id = $1 FOR UPDATE', [id]);
        if (!target) {
            await client.query('ROLLBACK');
            return 'absent';
        }
        if (target.role === 'admin' && role !== 'admin' && !admins.some(a => String(a.id) !== String(id))) {
            await client.query('ROLLBACK');
            return 'dernier_admin';
        }
        await client.query('UPDATE users SET role = $2 WHERE id = $1', [id, role]);
        await client.query('COMMIT');
        return 'ok';
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
};
