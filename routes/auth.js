const express = require('express');
const router = express.Router();
const Users = require('../models/Users.js');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const db = require('../app');
const activeUsers = require('../utils/activeUsers');
const errorLog = require('../utils/errorLog');
const loginAttempts = require('../utils/loginAttempts');
const resetTokens = require('../utils/resetTokens');
const resetPasswordEmailHtml = require('../utils/resetPasswordEmailHtml');
const verifyTokens = require('../utils/verifyTokens');
const verifyEmailHtml = require('../utils/verifyEmailHtml');
const sendEmail = require('../utils/sendEmail');
const welcomeEmailHtml = require('../utils/welcomeEmailHtml');
const authLog = require('../utils/authLog');
const authEmails = require('../utils/authEmails');
const oauthState = require('../utils/oauthState');
const twoFactor = require('../utils/twoFactor');
const userSessions = require('../utils/userSessions');
const banList = require('../utils/banList');
const safeRedirect = require('../utils/safeRedirect');
const sessionRoles = require('../utils/sessionRoles');
const { verifySignature } = require('../utils/campaigns');

const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
const BRUTE_FORCE_FAILS = 30;
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,30}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Comparé quand le compte n'existe pas : la durée de la réponse ne dit pas si un identifiant est connu
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

const baseUrl = () => process.env.BASE_URL || 'https://www.gertrudefestival.be';
const tr = res => res.locals.tr.auth;
const normEmail = value => String(value || '').trim().toLowerCase();
const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);
const clientIp = req => (req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
const isStrongPassword = pwd => typeof pwd === 'string' && pwd.length >= 8 && pwd.length <= 200 && /[A-Z]/.test(pwd) && /\d/.test(pwd);

// Sans destination demandée, chacun arrive là où il travaille
const TEAM_LANDING = { admin: '/admin', tresorier: '/admin/finances', scanner: '/check' };

function landingAfterLogin(user, redirect) {
    const target = safeRedirect(redirect);
    if (target !== '/') return target;
    return TEAM_LANDING[user.role] || '/';
}

const TEAM_LINK_LABEL = { admin: 'account_panel', tresorier: 'account_finances', scanner: 'account_scanner' };

function fillSession(req, user, profileName) {
    req.session.userId   = user.id;
    req.session.username = user.username;
    req.session.email    = user.email;
    req.session.role     = user.role;
    req.session.fullName = user.full_name || profileName || null;
    req.session.avatar   = user.avatar_url || null;
    // Heure de la dernière preuve d'identité : exigée récente pour les actions sensibles du panel
    req.session.authAt   = Date.now();
}

// Ouvre la session d'un compte dont l'identité vient d'être prouvée
function openSession(req, res, user, { redirect, remember, detail, profileName, event = 'login_ok' } = {}) {
    const ip = clientIp(req);
    const isTeam = ['admin', 'tresorier'].includes(user.role);
    if (isTeam && !authLog.forIp(ip).some(e => e.event === 'login_ok' && e.username === user.username)) {
        authEmails.newTeamLogin(user, ip);
    }
    authLog.record(event, ip, user.username, detail || (user.role !== 'user' ? `rôle ${user.role}` : null));
    // Le rôle vient d'être lu en base : le cache ne doit pas lui substituer une valeur plus ancienne
    sessionRoles.forget(user.id);
    const landing = landingAfterLogin(user, redirect);
    req.session.regenerate(err => {
        if (err) return res.status(500).render('login.hbs', { error: tr(res).err_server });
        fillSession(req, user, profileName);
        // « Rester connecté » ne vaut que pour le public : l'équipe garde une session courte
        if (remember && user.role === 'user') req.session.cookie.maxAge = REMEMBER_MS;
        req.session.save(() => res.redirect(landing));
    });
}

// Un échec de connexion : journal, verrouillage, et bannissement de l'adresse qui insiste
function noteFailure(req, identifier, detail) {
    const ip = clientIp(req);
    if (identifier) loginAttempts.record(identifier, ip);
    authLog.record('login_fail', ip, identifier || null, detail);
    const since = Date.now() - 60 * 60 * 1000;
    const fails = authLog.forIp(ip).filter(e => e.event === 'login_fail' && e.ts > since).length;
    if (fails >= BRUTE_FORCE_FAILS && !banList.isBanned(ip)) {
        banList.ban(ip, 60 * 60 * 1000, 'Force brute sur la connexion');
        errorLog.record('auth', `Adresse ${ip} bannie 1 h : ${fails} échecs de connexion en une heure`, '/auth/login');
    }
}

async function sendVerification(user, email) {
    const token = await verifyTokens.create(user.id, email || user.email);
    const verifyUrl = `${baseUrl()}/auth/verify/${token}`;
    await sendEmail(email || user.email, 'Confirme ton adresse email — Gertrude Festival', `Confirme ton adresse email : ${verifyUrl}`, [],
        verifyEmailHtml({ username: user.username, verifyUrl }));
}

const renderLogin = (res, status, data) => res.status(status).render('login.hbs', data);

// ── Double authentification à la connexion ──
// Mot de passe ou Google validés : la session reste « en attente » jusqu'au code à usage unique
function startSecondFactor(req, user, { redirect, remember }, done) {
    req.session.regenerate(err => {
        if (err) return done(err);
        req.session.pending2fa = { userId: user.id, username: user.username, redirect, remember: !!remember, at: Date.now() };
        req.session.save(done);
    });
}

const pendingSecondFactor = req => {
    const pending = req.session.pending2fa;
    return pending && Date.now() - pending.at < 10 * 60 * 1000 ? pending : null;
};

router.get('/2fa', (req, res) => {
    if (!pendingSecondFactor(req)) return res.redirect('/auth/login');
    res.render('two-factor.hbs', { hideNav: true, recovery: req.query.mode === 'recovery' });
});

router.post('/2fa', async (req, res) => {
    const pending = pendingSecondFactor(req);
    if (!pending) return res.redirect('/auth/login');
    const ip = clientIp(req);
    const refuse = (message, recovery) => res.status(401).render('two-factor.hbs', { hideNav: true, error: message, recovery });
    const useRecovery = req.body.mode === 'recovery';

    if (loginAttempts.isLocked(pending.username, ip)) {
        return refuse(tr(res).err_locked.replace('{n}', loginAttempts.remainingMinutes(pending.username, ip)), useRecovery);
    }
    try {
        const user = await Users.findById(pending.userId);
        if (!user) return res.redirect('/auth/login');
        const result = await twoFactor.verifyLogin(user.id, text(req.body.code, 40));
        if (!result.ok) {
            noteFailure(req, pending.username, 'code 2FA incorrect');
            return refuse(tr(res).err_code, useRecovery);
        }
        loginAttempts.reset(pending.username, ip);
        openSession(req, res, user, {
            redirect: pending.redirect,
            remember: pending.remember,
            detail: result.recovery ? `code de secours 2FA utilisé (${result.left} restant${result.left > 1 ? 's' : ''})` : 'avec 2FA'
        });
    } catch (error) {
        errorLog.record('db', `Erreur 2FA — ${error.message}`, '/auth/2fa');
        refuse(tr(res).err_server, useRecovery);
    }
});

// ── Newsletter ──
// Désabonnement en un clic depuis un email : la signature remplace la connexion
router.get('/desabonnement/:id/:sig', async (req, res) => {
    const t = tr(res);
    if (!verifySignature(req.params.id, req.params.sig)) {
        return res.status(400).render('error.hbs', { errorCode: '400', errorTitle: t.unsubscribe_invalid_title, errorMessage: t.unsubscribe_invalid });
    }
    try {
        await db.query('UPDATE users SET newsletter = false, newsletter_maj = NOW() WHERE id = $1', [req.params.id]);
        res.render('error.hbs', { errorCode: '✓', errorTitle: t.unsubscribe_ok_title, errorMessage: t.unsubscribe_ok });
    } catch (error) {
        errorLog.record('db', `Erreur désabonnement — ${error.message}`, '/auth/desabonnement');
        res.status(500).render('error.hbs', { errorCode: '500', errorTitle: 'Erreur', errorMessage: t.unsubscribe_invalid });
    }
});

// ── Connexion ──
router.get('/login', (req, res) => {
    const redirect = req.query.redirect || '';
    if (req.user) return res.redirect(landingAfterLogin(req.user, redirect));
    res.render('login.hbs', {
        redirect,
        ...(req.query.reset === '1' ? { reset: true } : {}),
        ...(req.query.verified === '1' ? { verified: true } : {})
    });
});

router.post('/login', async (req, res) => {
    const t = tr(res);
    const identifier = text(req.body.username, 255);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const redirect = req.body.redirect;
    const remember = req.body.remember === 'on';
    const ip = clientIp(req);
    const retry = (status, error) => renderLogin(res, status, { error, redirect, username: identifier, remember });

    if (!identifier || !password) return retry(400, t.err_required);

    if (loginAttempts.isLocked(identifier, ip)) {
        authLog.record('login_lock', ip, identifier);
        return retry(429, t.err_locked.replace('{n}', loginAttempts.remainingMinutes(identifier, ip)));
    }

    try {
        const user = await Users.findByUsernameOrEmail(identifier);
        const matches = await bcrypt.compare(password.slice(0, 200), (user && user.password) || DUMMY_HASH);
        if (!user || !user.password || !matches) {
            noteFailure(req, identifier, user && !user.password ? 'compte Google sans mot de passe' : 'identifiants incorrects');
            return retry(401, t.err_invalid_credentials);
        }
        loginAttempts.reset(identifier, ip);

        // Mot de passe juste, adresse pas encore confirmée : on rouvre la page d'attente,
        // avec le renvoi du lien, plutôt que de laisser la personne sans issue
        if (!user.email_verified) {
            req.session.pendingVerifyUserId = user.id;
            req.session.afterVerify = safeRedirect(redirect);
            return res.render('verify-pending.hbs', { hideNav: true, email: user.email });
        }
        if (user.totp_enabled) {
            return startSecondFactor(req, user, { redirect, remember }, err => {
                if (err) return retry(500, t.err_server);
                res.redirect('/auth/2fa');
            });
        }
        openSession(req, res, user, { redirect, remember });
    } catch (error) {
        errorLog.record('db', `Erreur login — ${error.message}`, '/auth/login');
        retry(500, t.err_server);
    }
});

// ── Inscription ──
router.get('/register', (req, res) => {
    if (req.user) return res.redirect(landingAfterLogin(req.user, req.query.redirect || ''));
    const inviteEmail = normEmail(req.query.email);
    res.render('register.hbs', {
        redirect: req.query.redirect || '',
        invite: text(req.query.invite, 128),
        inviteEmail,
        form: { email: inviteEmail }
    });
});

router.post('/register', async (req, res) => {
    const t = tr(res);
    const { password, redirect } = req.body;
    const invite = text(req.body.invite, 128);
    const form = {
        full_name: text(req.body.full_name, 100),
        username: text(req.body.username, 60),
        email: normEmail(req.body.email).slice(0, 255),
        phone: text(req.body.phone, 30),
        newsletter: req.body.newsletter === 'on'
    };
    // Les champs saisis et l'invitation reviennent avec l'erreur : rien à retaper
    const retry = (status, error) => res.status(status).render('register.hbs', { error, redirect, invite, inviteEmail: invite ? form.email : '', form });

    if (!form.username || !password || !form.email || !form.full_name) return retry(400, t.err_required);
    if (!USERNAME_RE.test(form.username)) return retry(400, t.err_username_rules);
    if (!EMAIL_RE.test(form.email)) return retry(400, t.err_email_invalid);
    if (!isStrongPassword(password)) return retry(400, t.err_password_rules);
    if (req.body.cgv !== 'on') return retry(400, t.err_cgv);

    try {
        if (await Users.findByUsername(form.username)) return retry(400, t.err_username_taken);
        if (await Users.findByEmail(form.email)) return retry(400, t.err_email_taken);

        const newUser = await Users.create({ ...form, password: await bcrypt.hash(password, 10) });

        // Invitation d'équipe : le rôle n'est appliqué qu'à l'adresse invitée
        if (invite) {
            const hash = crypto.createHash('sha256').update(invite).digest('hex');
            const { rows: invited } = await db.query(
                `UPDATE invitations SET used_at = NOW()
                 WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() AND LOWER(email) = LOWER($2)
                 RETURNING role`,
                [hash, form.email]
            );
            if (invited[0]) await db.query('UPDATE users SET role = $2 WHERE id = $1', [newUser.id, invited[0].role]);
        }

        try {
            await sendVerification(newUser);
        } catch (mailErr) {
            errorLog.record('email', `Erreur envoi vérification — ${mailErr.message}`, '/auth/register');
        }

        authLog.record('register', clientIp(req), newUser.username);
        // Ce navigateur pourra corriger l'adresse, et sera connecté dès le lien ouvert
        req.session.pendingVerifyUserId = newUser.id;
        req.session.afterVerify = safeRedirect(redirect);
        return res.render('verify-pending.hbs', { hideNav: true, email: newUser.email });
    } catch (error) {
        // Deux inscriptions simultanées : la contrainte d'unicité tranche
        if (error.code === '23505') return retry(400, t.err_email_taken);
        errorLog.record('db', `Erreur inscription — ${error.message}`, '/auth/register');
        retry(500, t.err_server);
    }
});

// ── Connexion / inscription Google (OAuth2) ──
function googleConfig() {
    return {
        clientId:     process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        redirectUri:  `${baseUrl()}/auth/google/callback`
    };
}

// Génère un username unique à partir d'une base (idéalement « Prénom Nom »)
async function uniqueUsername(base) {
    const candidate = (base || 'membre')
        .normalize('NFD').replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/\s+/g, '.')
        .replace(/[^a-z0-9._-]/g, '')
        .replace(/\.{2,}/g, '.')
        .replace(/^[._-]+|[._-]+$/g, '')
        .slice(0, 24) || 'membre';
    const root = candidate.length < 3 ? `${candidate}.gf` : candidate;
    for (let suffixe = 0; ; suffixe++) {
        const essai = suffixe === 0 ? root : `${root}${suffixe}`;
        if (!(await Users.findByUsername(essai))) return essai;
    }
}

router.get('/google', (req, res) => {
    const { clientId } = googleConfig();
    if (!clientId) {
        errorLog.record('config', 'GOOGLE_CLIENT_ID manquant', '/auth/google');
        return renderLogin(res, 500, { error: tr(res).err_google_unavailable });
    }
    const mode = req.query.mode === 'signup' ? 'signup' : 'login';
    const state = oauthState.create(safeRedirect(req.query.redirect || ''), mode);
    // À l'inscription, l'écran de consentement est affiché ; à la connexion, seulement le choix du compte
    res.redirect(googleAuthUrl(state, mode === 'signup' ? 'consent select_account' : 'select_account'));
});

function googleAuthUrl(state, prompt, loginHint) {
    const { clientId, redirectUri } = googleConfig();
    const params = new URLSearchParams({
        client_id:     clientId,
        redirect_uri:  redirectUri,
        response_type: 'code',
        scope:         'openid email profile',
        state,
        prompt
    });
    if (loginHint) params.set('login_hint', loginHint);
    return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

router.get('/google/callback', async (req, res) => {
    const t = tr(res);
    const { code, state, error: googleError } = req.query;
    const entry = oauthState.consume(state);
    // Confirmation d'identité d'un compte Google déjà connecté : la session reste la même
    const pendingConfirm = req.user && state && req.session.googleConfirm && req.session.googleConfirm.state === state
        ? req.session.googleConfirm : null;
    if (pendingConfirm) delete req.session.googleConfirm;
    if (googleError || !entry) {
        authLog.record('login_fail', clientIp(req), req.user ? req.user.username : null, 'Google: état invalide ou refus');
        if (pendingConfirm) {
            return renderConfirm(res, 400, { user: await Users.findById(req.user.id), redirect: pendingConfirm.redirect, error: t.err_google_cancelled });
        }
        return renderLogin(res, 400, { error: t.err_google_cancelled });
    }
    const redirect = safeRedirect(entry.redirect);
    const mode = entry.mode === 'signup' ? 'signup' : 'login';
    const { clientId, clientSecret, redirectUri } = googleConfig();

    try {
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' })
        });
        if (!tokenRes.ok) throw new Error(`token endpoint ${tokenRes.status}`);
        const { access_token } = await tokenRes.json();

        const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
            headers: { Authorization: `Bearer ${access_token}` }
        });
        if (!profileRes.ok) throw new Error(`userinfo ${profileRes.status}`);
        const profile = await profileRes.json();

        const googleId = profile.sub;
        const email    = normEmail(profile.email);
        const avatar   = profile.picture || null;
        if (pendingConfirm) return finishGoogleConfirm(req, res, googleId, pendingConfirm.redirect);
        if (!googleId || !email || profile.email_verified === false) {
            authLog.record('login_fail', clientIp(req), email || null, 'Google: profil incomplet');
            return renderLogin(res, 400, { error: t.err_google_no_email });
        }

        let user = await Users.findByGoogleId(googleId);
        let isNew = false;
        let linked = false;

        if (user) {
            if (avatar && avatar !== user.avatar_url) {
                await Users.updateAvatar(user.id, avatar);
                user.avatar_url = avatar;
            }
        } else {
            // Google garantit l'adresse : un compte existant à cette adresse est le même titulaire,
            // il est donc lié, à la connexion comme à l'inscription. linkGoogle retire le mot de
            // passe d'un compte jamais vérifié, qu'un tiers aurait pu créer d'avance.
            const existing = await Users.findByEmail(email);
            if (existing) {
                user = await Users.linkGoogle(existing.id, googleId, avatar);
                if (!user) throw new Error('compte disparu pendant la liaison Google');
                linked = true;
            } else if (mode === 'signup') {
                const username = await uniqueUsername(profile.name || email.split('@')[0]);
                user = await Users.createOAuth({ username, email, full_name: profile.name || username, googleId, newsletter: false, avatarUrl: avatar });
                isNew = true;
            } else {
                authLog.record('login_fail', clientIp(req), email, 'Google: aucun compte');
                return renderLogin(res, 403, { error: t.err_google_no_account, redirect: entry.redirect });
            }
        }

        if (isNew) {
            try {
                const html = welcomeEmailHtml({
                    username: user.username,
                    fullName: profile.name,
                    accountUrl: `${baseUrl()}/auth/account`,
                    ticketsUrl: `${baseUrl()}/billets`,
                    avatarUrl: avatar
                });
                await sendEmail(email, 'Bienvenue sur Gertrude Festival 🎉', `Bienvenue sur Gertrude Festival ! Ton compte est créé : ${baseUrl()}/auth/account`, [], html);
            } catch (mailErr) {
                errorLog.record('email', `Erreur envoi bienvenue Google — ${mailErr.message}`, '/auth/google/callback');
            }
        }

        if (user.totp_enabled) {
            return startSecondFactor(req, user, { redirect }, err => {
                if (err) return renderLogin(res, 500, { error: t.err_server });
                res.redirect('/auth/2fa');
            });
        }
        openSession(req, res, user, {
            redirect,
            profileName: profile.name,
            event: isNew ? 'register' : 'login_ok',
            detail: linked ? 'via Google (compte lié)' : 'via Google'
        });
    } catch (err) {
        errorLog.record('auth', `Erreur OAuth Google — ${err.message}`, '/auth/google/callback');
        if (pendingConfirm) {
            return renderConfirm(res, 500, { user: await Users.findById(req.user.id).catch(() => null), redirect: pendingConfirm.redirect, error: t.err_google_failed });
        }
        renderLogin(res, 500, { error: t.err_google_failed });
    }
});

// ── Déconnexion ──
function destroySession(req, res, done) {
    const ip = req.ip || req.socket?.remoteAddress;
    if (ip) activeUsers.remove(ip);
    req.session.destroy(() => {
        res.clearCookie('connect.sid');
        done();
    });
}

// Un simple lien ne déconnecte pas : une page tierce pourrait le faire ouvrir à quelqu'un
router.get('/logout', (req, res) => res.redirect(req.user ? '/auth/account' : '/'));

router.post('/logout', (req, res) => {
    const wantsJson = req.xhr || (req.get('accept') || '').includes('application/json');
    destroySession(req, res, () => (wantsJson ? res.json({ ok: true }) : res.redirect('/')));
});

// ── Vérification de l'adresse ──
router.post('/resend-verification', async (req, res) => {
    const email = normEmail(req.body.email);
    if (!email) return res.status(400).json({ ok: false });
    try {
        const user = await Users.findByEmail(email);
        if (user && !user.email_verified) await sendVerification(user);
    } catch (err) {
        errorLog.record('email', `Erreur renvoi vérification — ${err.message}`, '/auth/resend-verification');
    }
    res.json({ ok: true });
});

// Correction de l'adresse avant vérification : réservée au navigateur qui a créé le compte
router.post('/change-pending-email', async (req, res) => {
    const t = tr(res);
    const currentEmail = normEmail(req.body.currentEmail);
    const newEmail = normEmail(req.body.newEmail);
    if (!currentEmail || !newEmail) return res.status(400).json({ ok: false, error: t.err_required });
    if (!EMAIL_RE.test(newEmail)) return res.status(400).json({ ok: false, error: t.err_email_invalid });

    try {
        const user = await Users.findByEmail(currentEmail);
        if (!user || user.email_verified || user.id !== req.session.pendingVerifyUserId) {
            return res.status(403).json({ ok: false, error: t.err_pending_session });
        }
        if (await Users.findByEmail(newEmail)) return res.status(400).json({ ok: false, error: t.err_email_taken });

        await Users.updateEmail(user.id, newEmail);
        await sendVerification(user, newEmail);
    } catch (err) {
        errorLog.record('email', `Erreur changement email — ${err.message}`, '/auth/change-pending-email');
        return res.status(500).json({ ok: false, error: t.err_server });
    }
    res.json({ ok: true });
});

router.get('/verify/:token', async (req, res) => {
    const t = tr(res);
    try {
        const entry = await verifyTokens.consume(req.params.token);
        if (!entry) return res.render('login.hbs', { error: t.err_verify_link });
        await Users.verifyEmail(entry.userId);

        // Même navigateur que l'inscription : la personne vient de prouver mot de passe et adresse,
        // elle est connectée et reprend là où elle allait
        const afterVerify = req.session.afterVerify;
        if (req.session.pendingVerifyUserId === entry.userId) {
            const user = await Users.findById(entry.userId);
            if (user && !user.totp_enabled) {
                return openSession(req, res, user, { redirect: afterVerify, detail: 'après vérification de l\'adresse' });
            }
        }
        res.redirect('/auth/login?verified=1');
    } catch (err) {
        errorLog.record('db', `Erreur vérification email — ${err.message}`, '/auth/verify');
        res.render('login.hbs', { error: t.err_verify_failed });
    }
});

// ── Mot de passe oublié ──
router.get('/forgot', (req, res) => {
    res.render('forgot.hbs');
});

router.post('/forgot', async (req, res) => {
    const email = normEmail(req.body.email);
    if (!email) return res.render('forgot.hbs', { error: tr(res).err_required });
    authLog.record('reset_request', clientIp(req), email);
    try {
        const user = await Users.findByEmail(email);
        if (user && !user.email_verified) {
            await sendVerification(user);
        } else if (user) {
            const token = await resetTokens.create(user.id, user.email);
            const resetUrl = `${baseUrl()}/auth/reset/${token}`;
            await sendEmail(user.email, 'Réinitialisation de ton mot de passe — Gertrude Festival', `Réinitialise ton mot de passe : ${resetUrl}`, [],
                resetPasswordEmailHtml({ username: user.username, resetUrl }));
        }
    } catch (err) {
        errorLog.record('email', `Erreur reset password — ${err.message}`, '/auth/forgot');
    }
    res.render('forgot.hbs', { sent: true });
});

router.get('/reset/:token', async (req, res) => {
    try {
        const entry = await resetTokens.peek(req.params.token);
        if (!entry) return res.render('reset.hbs', { expired: true });
        res.render('reset.hbs', { token: req.params.token });
    } catch (err) {
        errorLog.record('db', `Erreur reset password — ${err.message}`, '/auth/reset');
        res.render('reset.hbs', { expired: true });
    }
});

router.post('/reset/:token', async (req, res) => {
    const t = tr(res);
    const { newPassword, confirm } = req.body;
    try {
        const entry = await resetTokens.consume(req.params.token);
        if (!entry) return res.render('reset.hbs', { expired: true });
        const problem = !newPassword || newPassword !== confirm ? t.err_passwords_differ
            : !isStrongPassword(newPassword) ? t.err_password_rules : null;
        if (problem) {
            // Jeton recréé pour laisser réessayer
            return res.render('reset.hbs', { token: await resetTokens.create(entry.userId, entry.email), error: problem });
        }
        await Users.updatePassword(entry.userId, await bcrypt.hash(newPassword, 10));
        // Un mot de passe réinitialisé ferme toutes les sessions : c'est souvent la réponse à un accès suspect
        await userSessions.closeOthers(entry.userId, null);
        const user = await Users.findById(entry.userId);
        if (user) authEmails.passwordChanged(user);
        authLog.record('reset_done', clientIp(req), entry.email);
        res.redirect('/auth/login?reset=1');
    } catch (err) {
        errorLog.record('db', `Erreur reset password apply — ${err.message}`, '/auth/reset');
        res.render('reset.hbs', { expired: true });
    }
});

// ── Confirmation d'identité avant une action sensible du panel ──
// Mot de passe, plus le code de l'application si la 2FA est active. Un compte sans mot de passe
// confirme avec son seul code ; sans mot de passe ni 2FA, il repasse par Google.
const confirmMethods = user => ({
    password: !!(user && user.password),
    code: !!(user && user.totp_enabled),
    google: !!(user && user.google_id && !user.password && !user.totp_enabled)
});

function renderConfirm(res, status, { user, redirect, error, recovery }) {
    const m = confirmMethods(user);
    const t = tr(res);
    res.status(status).render('confirm.hbs', {
        hideNav: true,
        redirect,
        redirectParam: encodeURIComponent(redirect),
        error,
        needPassword: m.password,
        needCode: m.code,
        recovery: !!recovery && m.code,
        googleOnly: m.google,
        noMethod: !m.password && !m.code && !m.google,
        note: m.password && m.code ? t.confirm_note_both : m.code ? t.confirm_note_code : t.confirm_note
    });
}

router.get('/confirm', async (req, res) => {
    if (!req.user) return res.redirect('/auth/login');
    const redirect = safeRedirect(req.query.redirect || '/admin');
    const user = await Users.findById(req.user.id);
    renderConfirm(res, 200, { user, redirect, recovery: req.query.mode === 'recovery' });
});

router.post('/confirm', async (req, res) => {
    if (!req.user) return res.redirect('/auth/login');
    const t = tr(res);
    const redirect = safeRedirect(req.body.redirect || '/admin');
    const recovery = req.body.mode === 'recovery';
    const ip = clientIp(req);
    let user = null;
    const refuse = (status, error) => renderConfirm(res, status, { user, redirect, error, recovery });
    try {
        user = await Users.findById(req.user.id);
        if (!user) return res.redirect('/auth/login');
        const m = confirmMethods(user);
        if (!m.password && !m.code) return refuse(400, m.google ? t.confirm_google : t.err_confirm_no_method);
        if (loginAttempts.isLocked(user.username, ip)) {
            authLog.record('login_lock', ip, user.username);
            return refuse(429, t.err_locked.replace('{n}', loginAttempts.remainingMinutes(user.username, ip)));
        }
        if (m.password && !(await bcrypt.compare(String(req.body.password || '').slice(0, 200), user.password))) {
            noteFailure(req, user.username, 'confirmation d\'identité : mot de passe incorrect');
            return refuse(401, t.err_current_password);
        }
        let detail = m.password ? 'mot de passe' : '';
        // Vérifié après le mot de passe : un code n'est consommé que si le reste est juste
        if (m.code) {
            const result = await twoFactor.verifyLogin(user.id, text(req.body.code, 40));
            if (!result.ok) {
                noteFailure(req, user.username, 'confirmation d\'identité : code 2FA incorrect');
                return refuse(401, t.err_code);
            }
            detail = [detail, result.recovery ? `code de secours 2FA (${result.left} restant${result.left > 1 ? 's' : ''})` : '2FA'].filter(Boolean).join(' et ');
        }
        loginAttempts.reset(user.username, ip);
        authLog.record('reauth_ok', ip, user.username, `confirmation d'identité : ${detail}`);
        req.session.authAt = Date.now();
        res.redirect(redirect);
    } catch (error) {
        errorLog.record('db', `Erreur confirmation d'identité — ${error.message}`, '/auth/confirm');
        refuse(500, t.err_server);
    }
});

router.get('/confirm/google', async (req, res) => {
    if (!req.user) return res.redirect('/auth/login');
    const t = tr(res);
    const redirect = safeRedirect(req.query.redirect || '/admin');
    const user = await Users.findById(req.user.id);
    if (!user) return res.redirect('/auth/login');
    if (!confirmMethods(user).google) return renderConfirm(res, 400, { user, redirect });
    if (!googleConfig().clientId) {
        errorLog.record('config', 'GOOGLE_CLIENT_ID manquant', '/auth/confirm/google');
        return renderConfirm(res, 500, { user, redirect, error: t.err_google_unavailable });
    }
    const ip = clientIp(req);
    if (loginAttempts.isLocked(user.username, ip)) {
        return renderConfirm(res, 429, { user, redirect, error: t.err_locked.replace('{n}', loginAttempts.remainingMinutes(user.username, ip)) });
    }
    const state = oauthState.create(redirect, 'login');
    req.session.googleConfirm = { state, redirect };
    req.session.save(() => res.redirect(googleAuthUrl(state, 'select_account', user.email)));
});

// Le compte Google choisi doit être celui de la session : un autre compte ne confirme rien
async function finishGoogleConfirm(req, res, googleId, redirect) {
    const t = tr(res);
    const ip = clientIp(req);
    const user = await Users.findById(req.user.id);
    if (!user || !confirmMethods(user).google || !googleId || String(user.google_id) !== String(googleId)) {
        noteFailure(req, req.user.username, 'confirmation d\'identité : autre compte Google');
        return renderConfirm(res, 401, { user, redirect, error: t.err_confirm_google_mismatch });
    }
    loginAttempts.reset(user.username, ip);
    authLog.record('reauth_ok', ip, user.username, 'confirmation d\'identité : Google');
    req.session.authAt = Date.now();
    res.redirect(redirect);
}

// ── Mon compte ──
const ACCOUNT_SUCCESS = ['newsletter', 'password_updated', 'profile', 'email_link', 'email_updated'];

async function renderAccount(req, res, extra = {}, status = 200) {
    const t = tr(res);
    let account = {};
    try {
        const { rows } = await db.query(
            `SELECT username, email, COALESCE(full_name, '') AS full_name, COALESCE(phone, '') AS phone, newsletter,
                    google_id IS NOT NULL AS google, password IS NOT NULL AS has_password, totp_enabled,
                    COALESCE(array_length(totp_recovery, 1), 0) AS recovery
             FROM users WHERE id = $1`,
            [req.user.id]
        );
        account = rows[0] || {};
    } catch { /* affichage par défaut */ }
    const key = ACCOUNT_SUCCESS.includes(req.query.success) ? `ok_${req.query.success}` : null;
    res.status(status).render('account.hbs', {
        account,
        googleOnly: !!(account.google && !account.has_password),
        teamLink: TEAM_LANDING[req.user.role] ? { href: TEAM_LANDING[req.user.role], label: t[TEAM_LINK_LABEL[req.user.role]] } : null,
        ...(key && !extra.error ? { success: t[key] } : {}),
        ...extra
    });
}

router.get('/account', (req, res) => {
    if (!req.user) return res.redirect('/auth/login?redirect=/auth/account');
    return renderAccount(req, res);
});

router.post('/account/newsletter', async (req, res) => {
    if (!req.user) return res.redirect('/auth/login');
    await db.query('UPDATE users SET newsletter = $2, newsletter_maj = NOW() WHERE id = $1', [req.user.id, req.body.newsletter === 'on']);
    res.redirect('/auth/account?success=newsletter');
});

router.post('/account/profile', async (req, res) => {
    if (!req.user) return res.redirect('/auth/login');
    const full_name = text(req.body.full_name, 100);
    if (!full_name) return renderAccount(req, res, { error: tr(res).err_fullname }, 400);
    await Users.updateProfile(req.user.id, { full_name, phone: text(req.body.phone, 30) });
    req.session.fullName = full_name;
    res.redirect('/auth/account?success=profile');
});

// Nouvelle adresse : elle ne remplace l'ancienne qu'une fois confirmée par le lien reçu
router.post('/account/email', async (req, res) => {
    if (!req.user) return res.redirect('/auth/login');
    const t = tr(res);
    const newEmail = normEmail(req.body.email);
    if (!EMAIL_RE.test(newEmail)) return renderAccount(req, res, { error: t.err_email_invalid }, 400);
    const user = await Users.findById(req.user.id);
    if (!user) return res.redirect('/auth/login');
    if (user.password && !(await bcrypt.compare(String(req.body.password || '').slice(0, 200), user.password))) {
        return renderAccount(req, res, { error: t.err_current_password }, 400);
    }
    if (newEmail === normEmail(user.email)) return res.redirect('/auth/account');
    if (await Users.findByEmail(newEmail)) return renderAccount(req, res, { error: t.err_email_taken }, 400);
    const token = await verifyTokens.create(user.id, newEmail, 'change');
    authEmails.emailChange(user, newEmail, `${baseUrl()}/auth/email-change/${token}`);
    res.redirect('/auth/account?success=email_link');
});

router.get('/email-change/:token', async (req, res) => {
    const t = tr(res);
    const entry = await verifyTokens.consume(req.params.token, 'change');
    const invalid = () => res.status(400).render('error.hbs', { errorCode: '400', errorTitle: t.err_link_title, errorMessage: t.err_verify_link });
    if (!entry) return invalid();
    const user = await Users.findById(entry.userId);
    if (!user || await Users.findByEmail(entry.email)) return invalid();
    await Users.updateEmail(user.id, entry.email);
    authEmails.emailChanged(user.email, user, entry.email);
    authLog.record('email_change', clientIp(req), user.username);
    if (req.user && req.user.id === user.id) {
        req.session.email = entry.email;
        return res.redirect('/auth/account?success=email_updated');
    }
    res.redirect('/auth/login?verified=1');
});

router.post('/account/password', async (req, res) => {
    if (!req.user) return res.redirect('/auth/login');
    const t = tr(res);
    const { current, newPassword, confirm } = req.body;
    const refuse = error => renderAccount(req, res, { error }, 400);
    if (!current || !newPassword || !confirm) return refuse(t.err_required);
    if (newPassword !== confirm) return refuse(t.err_passwords_differ);
    if (!isStrongPassword(newPassword)) return refuse(t.err_password_rules);
    try {
        const user = await Users.findById(req.user.id);
        if (!user || !user.password || !(await bcrypt.compare(String(current).slice(0, 200), user.password))) {
            return refuse(t.err_current_password);
        }
        await Users.updatePassword(user.id, await bcrypt.hash(newPassword, 10));
        // Les autres appareils sont déconnectés ; celui-ci reste ouvert
        await userSessions.closeOthers(user.id, req.sessionID);
        req.session.authAt = Date.now();
        authEmails.passwordChanged(user);
        authLog.record('password_change', clientIp(req), user.username);
        res.redirect('/auth/account?success=password_updated');
    } catch (err) {
        errorLog.record('db', `Erreur changement mdp — ${err.message}`, '/auth/account');
        refuse(t.err_server);
    }
});

// Double authentification, ouverte à tous les comptes
const twoFactorMessage = (res, error) => {
    const t = tr(res);
    return { expired: t.tfa_err_expired, code: t.err_code, already: t.tfa_err_already, password: t.err_current_password }[error.message] || t.err_server;
};

router.post('/account/2fa/start', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: tr(res).err_session });
    res.json(await twoFactor.start(req.session));
});

router.post('/account/2fa/confirm', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: tr(res).err_session });
    try {
        const codes = await twoFactor.confirm(req.session, req.body.code);
        authLog.record('2fa_on', clientIp(req), req.user.username);
        res.json({ ok: true, codes });
    } catch (error) {
        if (!(error instanceof twoFactor.TwoFactorError)) throw error;
        res.status(400).json({ error: twoFactorMessage(res, error) });
    }
});

router.post('/account/2fa/disable', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: tr(res).err_session });
    try {
        await twoFactor.disable(req.user.id, req.body.code, req.body.password);
        authLog.record('2fa_off', clientIp(req), req.user.username);
        res.json({ ok: true });
    } catch (error) {
        if (!(error instanceof twoFactor.TwoFactorError)) throw error;
        res.status(400).json({ error: twoFactorMessage(res, error) });
    }
});

router.post('/account/delete', async (req, res) => {
    if (!req.user) return res.redirect('/auth/login');
    const t = tr(res);
    try {
        const user = await Users.findById(req.user.id);
        if (!user) return res.redirect('/auth/login');
        if (req.body.confirm_delete !== 'on') return renderAccount(req, res, { error: t.err_delete_confirm, deleteOpen: true }, 400);
        // Compte Google sans mot de passe : la session authentifiée suffit
        if (user.password && !(await bcrypt.compare(String(req.body.password || '').slice(0, 200), user.password))) {
            return renderAccount(req, res, { error: t.err_current_password, deleteOpen: true }, 400);
        }
        await Users.deleteAccount(req.user.id);
        await userSessions.closeOthers(req.user.id, req.sessionID);
        authLog.record('account_delete', clientIp(req), user.username);
        destroySession(req, res, () => res.redirect('/'));
    } catch (err) {
        errorLog.record('db', `Erreur suppression compte — ${err.message}`, '/auth/account');
        renderAccount(req, res, { error: t.err_server }, 500);
    }
});

module.exports = router;
