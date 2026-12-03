import bundledKeys from './me-actions-keys.json';

// 只信任这个仓库、这个分支上的估值工作流签发的短期身份。
const issuer = 'https://token.actions.githubusercontent.com';
const audience = 'https://xinran.wiki/api/me/data';
const ref = 'refs/heads/claude/nifty-einstein-12pt6v';
const workflow = 'XinranZHANG-0819/PersonalWebsite/.github/workflows/update-me.yml@' + ref;
const trustedEvents = new Set(['schedule', 'workflow_dispatch', 'workflow_run']);
const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const decoder = new TextDecoder();
const encoder = new TextEncoder();
let keysPromise, keysUntil = 0;

function decode(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error('Invalid base64url');
  return Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

async function signingKeys() {
  if (!keysPromise || Date.now() >= keysUntil) {
    keysUntil = Date.now() + 5 * 60 * 1000;
    keysPromise = fetch(issuer + '/.well-known/jwks', {
      redirect: 'error',
    }).then(async (response) => {
      if (!response.ok) throw new Error('GitHub signing keys unavailable');
      return (await response.json()).keys;
    }).catch((error) => { keysPromise = null; throw error; });
  }
  return keysPromise;
}

export async function hasDailyValuationIdentity(request) {
  const supplied = request.headers.get('authorization') || '';
  if (supplied.length > 16384) return false;
  const match = supplied.match(/^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/);
  if (!match) return false;
  try {
    const [, header, payload, signature] = match;
    const h = JSON.parse(decoder.decode(decode(header)));
    const p = JSON.parse(decoder.decode(decode(payload)));
    const now = Date.now() / 1000;
    if (h.alg !== 'RS256' || typeof h.kid !== 'string' ||
        p.iss !== issuer || p.aud !== audience || p.workflow_ref !== workflow ||
        p.repository_id !== '1405185864' || p.repository_owner_id !== '334022149' ||
        p.ref !== ref || p.runner_environment !== 'github-hosted' || !trustedEvents.has(p.event_name) ||
        !Number.isFinite(p.iat) || !Number.isFinite(p.nbf) || !Number.isFinite(p.exp) ||
        p.iat > now + 30 || p.nbf > now + 30 || p.exp <= now || p.exp - p.iat > 600) return false;
    const matches = (k) => k.kid === h.kid && k.kty === 'RSA' && k.alg === 'RS256' && k.use === 'sig';
    const jwk = bundledKeys.find(matches) ?? (await signingKeys()).find(matches);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
    return await crypto.subtle.verify(algorithm, key, decode(signature), encoder.encode(header + '.' + payload));
  } catch {
    return false;
  }
}
