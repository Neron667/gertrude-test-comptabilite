const { BrevoClient, BrevoEnvironment } = require('@getbrevo/brevo');
const fs = require('fs');
const path = require('path');
const errorLog = require('./errorLog');

async function sendEmail(to, subject, text, attachmentsPaths, htmlContent, options = {}) {
  const client = new BrevoClient({
    apiKey: process.env.BREVO_API_KEY,
    environment: BrevoEnvironment.Production
  });

  const pathsArray = Array.isArray(attachmentsPaths)
    ? attachmentsPaths.filter(Boolean)
    : (attachmentsPaths ? [attachmentsPaths] : []);

  const attachment = pathsArray.map(filePath => ({
    name: path.basename(filePath),
    content: fs.readFileSync(filePath).toString('base64')
  }));

  const masked = [].concat(to).map(address => String(address).replace(/^(.).*(@.*)$/, '$1…$2')).join(', ');
  console.log('📧 Envoi d\'email via Brevo à :', masked);

  try {
    const info = await client.transactionalEmails.sendTransacEmail({
      to: [].concat(to).map(email => ({ email })),
      ...(options.cc && options.cc.length ? { cc: options.cc.map(email => ({ email })) } : {}),
      ...(options.bcc && options.bcc.length ? { bcc: options.bcc.map(email => ({ email })) } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      sender: options.sender || { email: process.env.EMAIL_USER || 'noreply@gertrudefestival.be', name: 'Gertrude Festival' },
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
      subject,
      textContent: text,
      ...(htmlContent ? { htmlContent } : {}),
      ...(attachment.length > 0 || options.attachments?.length ? { attachment: [...attachment, ...(options.attachments || [])] } : {}),
    });
    console.log('✅ Email envoyé avec succès :', info.body?.messageId);
  } catch (err) {
    console.error('❌ Erreur envoi email:', err.message);
    errorLog.record('email', `Échec envoi à ${to} — ${err.message}`, null);
    throw err;
  }
}

module.exports = sendEmail;
