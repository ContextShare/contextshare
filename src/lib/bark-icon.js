// Share the site's PNG with Bark without forwarding URL credentials or query parameters.
function barkIconUrl(appUrl) {
  try {
    const url = new URL(appUrl);
    if (url.protocol === 'https:') return `${url.origin}/apple-icon.png`;
  } catch {
    // Missing or malformed site configuration must not prevent delivery.
  }
}

module.exports = { barkIconUrl };
