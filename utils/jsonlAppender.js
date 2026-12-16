// Fichier JSONL en ajout seul, borné à `maxLines` lignes, partagé par auditLog, authLog et errorLog.
// L'ajout reste synchrone (ordre garanti, rien en attente en cas d'arrêt). Le nombre de lignes est
// tenu en mémoire : le fichier n'est relu qu'à la rotation, lancée au-delà de maxLines × 1,2 et
// exécutée en asynchrone, une seule à la fois.
const fs   = require('fs');
const path = require('path');

const ROTATE_FACTOR = 1.2;

function countNewlines(buf) {
  let n = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] === 10) n++;
  return n;
}

function countLines(file) {
  try {
    const buf = fs.readFileSync(file);
    return countNewlines(buf) + (buf.length && buf[buf.length - 1] !== 10 ? 1 : 0);
  } catch {
    return 0;
  }
}

function createAppender(file, maxLines, onError = () => {}) {
  let lines = countLines(file);
  let rotating = null;
  let retryAfter = 0;

  function appendLine(text) {
    try {
      fs.appendFileSync(file, text);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, text);
    }
  }

  // Les lignes ajoutées pendant la lecture asynchrone sont recopiées depuis l'ancien fichier
  // juste avant le renommage, dans une même séquence synchrone : aucun ajout ne peut s'y glisser.
  async function rotate() {
    const tmp = file + '.rotation';
    try {
      const read = await fs.promises.readFile(file);
      // Seules les lignes complètes sont reprises : la suite est lue avec la fin du fichier
      const buf = read.subarray(0, read.lastIndexOf(10) + 1);
      const all = buf.toString('utf8').split('\n').filter(Boolean);
      const kept = all.slice(-maxLines);
      await fs.promises.writeFile(tmp, kept.length ? kept.join('\n') + '\n' : '');

      const fd = fs.openSync(file, 'r');
      let tail;
      try {
        const size = fs.fstatSync(fd).size;
        if (size < buf.length) throw new Error('fichier raccourci pendant la rotation');
        tail = Buffer.alloc(size - buf.length);
        if (tail.length) fs.readSync(fd, tail, 0, tail.length, buf.length);
      } finally {
        fs.closeSync(fd);
      }
      if (tail.length) fs.appendFileSync(tmp, tail);
      fs.renameSync(tmp, file);
      lines = kept.length + countNewlines(tail);
    } catch (e) {
      fs.promises.unlink(tmp).catch(() => {});
      lines = countLines(file);
      retryAfter = Date.now() + 60000;
      onError(e);
    }
  }

  // Une rotation à la fois ; les ajouts arrivés pendant son exécution sont réévalués à la fin
  function maybeRotate() {
    if (rotating || lines <= maxLines * ROTATE_FACTOR || Date.now() < retryAfter) return;
    rotating = rotate().finally(() => { rotating = null; maybeRotate(); });
  }

  function append(entry) {
    appendLine(JSON.stringify(entry) + '\n');
    lines++;
    maybeRotate();
  }

  // Pour les tests : attendre la fin des rotations en cours
  async function idle() {
    while (rotating) await rotating;
  }

  return { append, idle, lineCount: () => lines };
}

module.exports = { createAppender };
