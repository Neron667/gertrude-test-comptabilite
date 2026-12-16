// Procès-verbal des votes d'une assemblée clôturée : résultats, empreinte de chaque registre et
// empreinte du registre de l'assemblée, avec les cadres de signature du président et des
// scrutateurs. Une fois signé (module Documents), il atteste l'empreinte : tout membre peut la
// comparer à celle du registre téléchargé depuis son lien.
const path        = require('path');
const PDFDocument = require('pdfkit');

const FONT_DIR = path.join(__dirname, '../public/fonts');
const INK = '#1a1a2e';
const MUTED = '#5c5f6b';
const LINE = '#d5d7de';

function generate(data) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 56, bottom: 56, left: 56, right: 56 },
      info: { Title: `Procès-verbal des votes : ${data.assemblee.titre}`, Author: 'Gertrude Festival' },
    });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.registerFont('regular', path.join(FONT_DIR, 'poppins.regular.ttf'));
    doc.registerFont('medium', path.join(FONT_DIR, 'Poppins-Medium.ttf'));
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const left = doc.page.margins.left;
    const ensure = height => {
      if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
    };
    const rule = () => {
      doc.moveTo(left, doc.y).lineTo(left + width, doc.y).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.moveDown(0.6);
    };

    const a = data.assemblee;
    doc.font('medium').fontSize(18).fillColor(INK).text('Procès-verbal des votes');
    doc.moveDown(0.2);
    doc.font('medium').fontSize(12).text(a.titre);
    doc.font('regular').fontSize(9.5).fillColor(MUTED)
      .text([a.date, a.lieu].filter(Boolean).join(' · ') || ' ')
      .text(`Membres inscrits : ${data.stats.membres} · Clôture : ${a.clotureeLe}`);
    doc.moveDown(0.8);
    rule();

    const resolutions = data.resolutions.filter(r => !r.estPoint);
    if (!resolutions.length) doc.font('regular').fontSize(10).fillColor(INK).text('Aucune résolution.');
    for (const r of resolutions) {
      ensure(90);
      doc.font('medium').fontSize(10.5).fillColor(INK).text(`${r.numero}  ${r.libelle}`);
      doc.font('regular').fontSize(9).fillColor(MUTED)
        .text(`${r.secret ? 'Vote secret' : 'Vote nominatif'} · ${r.majoriteLabel}`);
      doc.fillColor(INK).fontSize(9.5);
      if (r.result) {
        const decision = r.result.adopted ? 'Adoptée' : 'Rejetée';
        doc.text(`Votants : ${r.result.votants} sur ${r.result.membres} · Pour : ${r.result.pour} · Contre : ${r.result.contre} · Abstention : ${r.result.abstention}`);
        doc.font('medium').text(decision);
      } else {
        doc.text('Non soumise au vote.');
      }
      if (r.empreinte) {
        doc.font('regular').fontSize(8).fillColor(MUTED).text('Empreinte du registre : ', { continued: true })
          .font('Courier').text(r.empreinte);
      }
      doc.moveDown(0.7);
    }

    ensure(170);
    rule();
    doc.font('medium').fontSize(11).fillColor(INK).text('Vérification');
    doc.moveDown(0.3);
    doc.font('regular').fontSize(9).fillColor(INK).text(
      'Chaque voix exprimée a donné au votant un reçu personnel. Le registre de vérification, publié sur la page de vote '
      + 'de chaque membre pendant 30 jours après la clôture, liste tous les bulletins avec leur reçu et la liste des votants. '
      + 'Chaque membre peut y retrouver son reçu et recompter les voix. L\'empreinte SHA-256 du registre de l\'assemblée '
      + 'est la suivante ; toute modification du registre la change.',
      { align: 'left' }
    );
    doc.moveDown(0.5);
    doc.font('Courier').fontSize(9.5).text(a.empreinte || 'Assemblée non clôturée.');
    doc.moveDown(1.2);

    ensure(150);
    doc.font('medium').fontSize(11).text('Signatures');
    doc.moveDown(0.6);
    const roles = ['Présidence de séance', 'Scrutateur ou scrutatrice', 'Scrutateur ou scrutatrice'];
    const gap = 14;
    const boxWidth = (width - gap * (roles.length - 1)) / roles.length;
    const top = doc.y;
    roles.forEach((role, i) => {
      const x = left + i * (boxWidth + gap);
      doc.font('regular').fontSize(9).fillColor(MUTED).text(role, x, top, { width: boxWidth });
      doc.text('Nom :', x, top + 18, { width: boxWidth });
      doc.rect(x, top + 36, boxWidth, 70).lineWidth(0.5).strokeColor(LINE).stroke();
    });
    doc.x = left;
    doc.y = top + 116;
    doc.end();
  });
}

module.exports = { generate };
