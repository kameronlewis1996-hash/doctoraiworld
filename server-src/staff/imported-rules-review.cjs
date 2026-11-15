const { createHash } = require('node:crypto');
function createImportedRulesReviewHandler({ core, page = require('./imported-rules-page.cjs') }) {
  return async function importedRulesReview(request, response) {
    core.noStore(response);
    response.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (request.method !== 'GET') return response.status(405).json({ error: 'Method not allowed.' });
    try {
      const session = await core.identityFromRequest(request);
      if (!session) return response.status(401).json({ error: 'Sign in with an authorised DoctorAI staff account.' });
      if (!core.isAdmin(session)) return response.status(403).json({ error: 'DoctorAI staff admin access is required.' });
      const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => "'sha256-" + createHash('sha256').update(m[1]).digest('base64') + "'");
      response.setHeader('Content-Security-Policy', "default-src 'none'; script-src " + scripts.join(' ') + "; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
      response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      return response.status(200).send(page);
    } catch {
      return response.status(503).json({ error: 'Staff review unavailable.' });
    }
  };
}
module.exports = { createImportedRulesReviewHandler };
