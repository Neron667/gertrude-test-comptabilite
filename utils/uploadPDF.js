const path = require('path');

async function uploadPDF(localPath) {
  const filename = path.basename(localPath);
  return `/files/tickets/${filename}`;
}

module.exports = { uploadPDF };
