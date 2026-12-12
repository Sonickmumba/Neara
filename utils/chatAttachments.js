const cloudinary = require('cloudinary').v2;
const { CHAT_ATTACHMENT_FOLDER } = require('./imageService');

const attachmentPath = (conversationId, attachmentId) =>
  `/api/conversations/${conversationId}/attachments/${attachmentId}`;

// Only recognize legacy uploads from this installation's chat folder.
function legacyAsset(value) {
  if (!value || !process.env.CLOUDINARY_CLOUD_NAME) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== 'https://res.cloudinary.com' || url.username || url.password) return null;
  const parts = url.pathname.split('/');
  if (parts[1] !== process.env.CLOUDINARY_CLOUD_NAME || parts[3] !== 'upload') return null;
  const resource_type = parts[2];
  const path = parts.slice(4);
  if (/^v\d+$/.test(path[0])) path.shift();
  if (path.length !== 2 || path[0] !== CHAT_ATTACHMENT_FOLDER ||
      !/^[\w-]+(?:\.[a-zA-Z0-9]+)?$/.test(path[1])) return null;
  if (resource_type === 'raw') return { public_id: path.join('/'), resource_type, format: null };
  if (resource_type !== 'image' || !/\.(jpe?g|gif|png|webp|avif)$/i.test(path[1])) return null;
  const [id, format] = path[1].split('.');
  return { public_id: path[0] + '/' + id, resource_type, format };
}

function signedAssetUrl(asset) {
  return cloudinary.url(asset.public_id, {
    type: 'authenticated',
    resource_type: asset.resource_type,
    format: asset.format || undefined,
    sign_url: true,
    secure: true,
  });
}

module.exports = { attachmentPath, legacyAsset, signedAssetUrl };
