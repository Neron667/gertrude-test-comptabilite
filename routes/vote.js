// Espace de vote d'un membre : le jeton du lien personnel est la seule authentification, car les
// membres de l'assemblée n'ont pas forcément de compte sur le site.
const express   = require('express');
const rateLimit = require('express-rate-limit');
const router    = express.Router();
const db        = require('../app');
const errorLog  = require('../utils/errorLog');
const service   = require('../utils/voteService');

// Une salle d'AG partage souvent la même IP (Wi-Fi) : la limite porte sur le lien, pas sur l'adresse.
const actionLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `vote:${req.params.token}`,
  handler: (req, res) => res.status(429).json({ error: res.locals.tr.vote.err_rate }),
});

function noStore(res) {
  res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' });
}

async function loadMember(req, res, next) {
  try {
    const membre = await service.loadMemberByToken(req.params.token);
    if (!membre) return next('route');
    req.membre = membre;
    next();
  } catch (err) { next(err); }
}

function fail(res, err, context) {
  const tr = res.locals.tr.vote;
  if (err instanceof service.VoteError) {
    return res.status(err.status).json({ error: tr[`err_${err.code}`] || tr.err_server });
  }
  errorLog.record('vote', `${context} : ${err.message}`, null);
  res.status(500).json({ error: tr.err_server });
}

// Explication publique de la sécurité du vote, liée depuis chaque page de vote.
router.get('/securite', (req, res) => {
  res.set('X-Robots-Tag', 'noindex');
  res.render('vote-securite.hbs', { hideNav: true, noIndex: true, pageTitle: res.locals.tr.vote_secu.page_title });
});

router.get('/:token', loadMember, async (req, res, next) => {
  try {
    noStore(res);
    const tr = res.locals.tr.vote;
    const { membre } = req;
    if (service.assemblyState(membre.assemblee) === 'expired') {
      return res.status(410).render('vote.hbs', {
        hideNav: true, noIndex: true, pageTitle: tr.page_title,
        unavailable: true, titre: membre.assemblee.titre,
      });
    }
    if (!membre.viewed_at) await db.query('UPDATE vote_membres SET viewed_at = now() WHERE id = $1 AND viewed_at IS NULL', [membre.id]);
    const view = await service.memberView(membre.id);
    res.render('vote.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: tr.page_title,
      titre: view.assemblee.titre,
      payload: { token: membre.token, lang: res.locals.lang, view, strings: tr },
    });
  } catch (err) { next(err); }
});

router.get('/:token/etat', loadMember, async (req, res) => {
  noStore(res);
  try {
    res.json(await service.memberView(req.membre.id));
  } catch (err) { fail(res, err, 'Lecture de la page de vote'); }
});

// Flux de la page : l'état complet est poussé à chaque changement qui concerne ce membre,
// sans sondage, pour qu'une salle entière ne multiplie pas les requêtes.
router.get('/:token/flux', loadMember, (req, res) => {
  const { membre } = req;
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Robots-Tag': 'noindex' });
  res.flushHeaders();

  const write = chunk => {
    res.write(chunk);
    if (typeof res.flush === 'function') res.flush();
  };
  let last = '';
  let timer = null;
  let closed = false;

  const push = async () => {
    timer = null;
    try {
      const view = await service.memberView(membre.id, membre.token);
      if (closed) return;
      if (!view) {
        write('event: gone\ndata: {}\n\n');
        return res.end();
      }
      const data = JSON.stringify(view);
      if (data === last) return;
      last = data;
      write(`data: ${data}\n\n`);
    } catch (err) {
      errorLog.record('vote', `Flux de vote : ${err.message}`, null);
    }
  };
  // Plusieurs changements rapprochés (ouverture de plusieurs résolutions) ne donnent qu'un envoi.
  const onChange = change => {
    if (change.assembleeId !== membre.assemblee_id) return;
    if (change.membreIds && !change.membreIds.has(membre.id)) return;
    if (!timer) timer = setTimeout(push, 250);
  };

  service.hub.on('change', onChange);
  push();
  const keepAlive = setInterval(() => write(': ping\n\n'), 25000);
  req.on('close', () => {
    closed = true;
    clearInterval(keepAlive);
    clearTimeout(timer);
    service.hub.off('change', onChange);
  });
});

// Registres de vérification, publiés aux membres après la clôture : celui d'une résolution close,
// ou celui de l'assemblée (résolutions closes jusqu'ici, définitif à la clôture de l'assemblée).
function sendRegister(res, text, filename) {
  res.set({
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Disposition': `inline; filename="${filename}"`,
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex',
  });
  res.send(text);
}

router.get('/:token/registre/:rid(\\d+)', loadMember, async (req, res) => {
  try {
    if (service.assemblyState(req.membre.assemblee) === 'expired') return res.status(410).json({ error: res.locals.tr.vote.err_closed });
    const { rows: [resolution] } = await db.query(
      `SELECT * FROM vote_resolutions WHERE id = $1 AND assemblee_id = $2 AND statut = 'close' AND empreinte IS NOT NULL`,
      [req.params.rid, req.membre.assemblee_id]
    );
    if (!resolution) return res.status(404).json({ error: res.locals.tr.vote.err_not_found });
    const register = await service.resolutionRegister(resolution);
    sendRegister(res, register.text, `registre-resolution-${resolution.id}.txt`);
  } catch (err) { fail(res, err, 'Registre de résolution'); }
});

router.get('/:token/registre', loadMember, async (req, res) => {
  try {
    if (service.assemblyState(req.membre.assemblee) === 'expired') return res.status(410).json({ error: res.locals.tr.vote.err_closed });
    const register = await service.assemblyRegister(req.membre.assemblee);
    sendRegister(res, register.text, `registre-verification-ag-${req.membre.assemblee_id}.txt`);
  } catch (err) { fail(res, err, 'Registre d\'assemblée'); }
});

router.post('/:token/voter', actionLimiter, loadMember, async (req, res) => {
  noStore(res);
  try {
    const body = req.body || {};
    const cast = await service.castVote({
      token: req.membre.token,
      resolutionId: Number(body.resolution),
      membreId: Number(body.membre),
      choix: String(body.choix || ''),
    });
    // Le reçu n'est donné qu'ici, une seule fois : le serveur ne sait plus à qui il appartient.
    res.json({ ok: true, recu: cast.recu, view: await service.memberView(req.membre.id) });
  } catch (err) { fail(res, err, 'Vote'); }
});

module.exports = router;
