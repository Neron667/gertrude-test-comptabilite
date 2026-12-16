// Email envoyé à l'acheteur après un remboursement (billet seul ou commande entière).
// Les billets d'une commande peuvent avoir été transférés : un email par destinataire.
const db = require('../app');
const sendEmail = require('./sendEmail');
const errorLog = require('./errorLog');
const { emailLayout, infoBox, paragraph, esc } = require('./emailLayout');

const euros = value => Number(value || 0).toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';

function render(tickets) {
    const total = tickets.reduce((sum, t) => sum + Number(t.montant || 0), 0);
    const plural = tickets.length > 1;
    const prenom = String(tickets[0].nom || '').trim().split(/\s+/)[0];
    const edition = tickets[0].edition || 'Gertrude Festival';
    const rows = tickets.map(t => `<tr>
        <td style="padding:6px 0;font-size:13px;color:#333;">${esc(t.billet)}${t.beneficiaire ? ` <span style="color:#888;">· ${esc(t.beneficiaire)}</span>` : ''}</td>
        <td style="padding:6px 0;font-size:13px;font-weight:600;text-align:right;">${esc(euros(t.montant))}</td>
      </tr>`).join('');
    const table = `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eee;border-radius:8px;margin-bottom:28px;">
      <tr><td style="padding:16px 20px;">
        <table width="100%" cellpadding="0" cellspacing="0">
          ${rows}
          <tr><td colspan="2" style="padding:8px 0 0;border-top:1px solid #f0f0f0;"></td></tr>
          <tr><td style="padding:6px 0;font-size:13px;color:#888;">Total remboursé</td><td style="padding:6px 0;font-size:14px;font-weight:700;text-align:right;">${esc(euros(total))}</td></tr>
        </table>
      </td></tr>
    </table>`;

    const intro = plural
        ? `Tes ${tickets.length} billets pour ${esc(edition)} ont été remboursés.`
        : `Ton billet pour ${esc(edition)} a été remboursé.`;
    const html = emailLayout({
        title: 'Remboursement confirmé',
        badge: 'REMBOURSEMENT',
        badgeIcon: '🎟️',
        greeting: prenom ? `Bonjour ${esc(prenom)},` : 'Bonjour,',
        bodyHtml: paragraph(intro)
            + table
            + paragraph(`Le montant de <strong>${esc(euros(total))}</strong> est reversé sur le moyen de paiement utilisé lors de l'achat. Selon ta banque, il apparaît sur ton compte sous 5 à 10 jours ouvrés.`)
            + infoBox(plural
                ? 'Ces billets ne sont plus valables : leur QR code sera refusé à l\'entrée.'
                : 'Ce billet n\'est plus valable : son QR code sera refusé à l\'entrée.'),
    });
    const text = [
        prenom ? `Bonjour ${prenom},` : 'Bonjour,',
        '',
        plural ? `Tes ${tickets.length} billets pour ${edition} ont été remboursés.` : `Ton billet pour ${edition} a été remboursé.`,
        '',
        ...tickets.map(t => `- ${t.billet}${t.beneficiaire ? ` (${t.beneficiaire})` : ''} : ${euros(t.montant)}`),
        `Total remboursé : ${euros(total)}`,
        '',
        'Le montant est reversé sur le moyen de paiement utilisé lors de l\'achat, sous 5 à 10 jours ouvrés selon ta banque.',
        plural ? 'Ces billets ne sont plus valables à l\'entrée.' : 'Ce billet n\'est plus valable à l\'entrée.',
        '',
        'Une question ? info@gertrudefestival.be',
    ].join('\n');
    const subject = plural ? 'Tes billets ont été remboursés — Gertrude Festival' : 'Ton billet a été remboursé — Gertrude Festival';
    return { subject, text, html };
}

// Retourne { sent, failed } : n'échoue jamais, le remboursement est déjà acquis.
// Aucune préférence de langue n'est enregistrée par compte : l'email part en français.
async function sendRefundEmails(ticketIds) {
    const result = { sent: 0, failed: 0 };
    let rows;
    try {
        ({ rows } = await db.query(
            `SELECT be.id, be.beneficiaire, be.rembourse_montant AS montant, b.nom AS billet, e.nom AS edition,
                    LOWER(COALESCE(NULLIF(be.email, ''), u.email)) AS email,
                    COALESCE(be.beneficiaire, u.full_name, u.username) AS nom
             FROM billets_emis be
             JOIN billets b ON b.id = be.billet_id
             LEFT JOIN editions e ON e.id = b.edition_id
             LEFT JOIN users u ON u.id = be.user_id
             WHERE be.id = ANY($1::int[]) AND be.rembourse_at IS NOT NULL
             ORDER BY be.id`,
            [ticketIds]
        ));
    } catch (err) {
        errorLog.record('email', `Email de remboursement non envoyé — ${err.message}`, '/admin');
        return { sent: 0, failed: ticketIds.length ? 1 : 0 };
    }

    const byRecipient = new Map();
    for (const row of rows) {
        if (!row.email) {
            result.failed++;
            errorLog.record('email', `Email de remboursement non envoyé : billet #${row.id} sans adresse`, '/admin');
            continue;
        }
        if (!byRecipient.has(row.email)) byRecipient.set(row.email, []);
        byRecipient.get(row.email).push(row);
    }

    for (const [email, tickets] of byRecipient) {
        const { subject, text, html } = render(tickets);
        try {
            await sendEmail(email, subject, text, [], html);
            result.sent++;
        } catch {
            // sendEmail a déjà inscrit l'échec dans errorLog
            result.failed++;
        }
    }
    return result;
}

module.exports = { sendRefundEmails };
