// Gmail access for background reply alerts. The student opts in once; Google then gives the server a long-term
// "refresh token" (read-only Gmail), kept in a server-only collection (secrets/{uid}) that the browser can never read.
export const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '1042436528905-uqem2okp7avup8vq5vngfs8i4au33v34.apps.googleusercontent.com';
export const hasClientSecret = () => !!process.env.GOOGLE_CLIENT_SECRET;

const form = o => new URLSearchParams(o).toString();
async function tokenCall(body, fetchImpl) {
  const r = await fetchImpl('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_id: CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET || '', ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error_description || j.error || `Google said ${r.status}`), { code: j.error, status: r.status });
  return j;
}
// Trades the one-time code from the browser's Google pop-up for tokens.
export const exchangeCode = (code, fetchImpl = fetch) => tokenCall({ code, grant_type: 'authorization_code', redirect_uri: 'postmessage' }, fetchImpl);
export const refreshAccess = (refresh_token, fetchImpl = fetch) => tokenCall({ refresh_token, grant_type: 'refresh_token' }, fetchImpl);
export const revokeToken = (token, fetchImpl = fetch) => fetchImpl('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ token }) }).catch(() => {});

const gmail = async (access, path, fetchImpl) => {
  const r = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { headers: { Authorization: `Bearer ${access}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error?.message || `Gmail said ${r.status}`), { status: r.status });
  return j;
};
export const myAddress = async (access, fetchImpl = fetch) => (await gmail(access, 'profile', fetchImpl)).emailAddress || '';
const header = (m, name) => (m.payload?.headers || []).find(h => h.name.toLowerCase() === name)?.value || '';
export const emailOnly = s => ((String(s).match(/<([^>]+)>/) || [])[1] || String(s)).trim().toLowerCase();
export const niceName = s => (String(s).replace(/<[^>]*>/, '').replace(/["']/g, '').trim() || emailOnly(s));

// Plain-text body of a message (first text/plain part, else the HTML with tags removed), without the quoted older emails.
const b64 = s => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
function findPart(p, type) { if (!p) return ''; if (p.mimeType === type && p.body?.data) return b64(p.body.data); for (const c of p.parts || []) { const r = findPart(c, type); if (r) return r; } return ''; }
export function bodyText(payload) {
  let t = findPart(payload, 'text/plain');
  if (!t) t = findPart(payload, 'text/html').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const lines = t.replace(/\r/g, '').split('\n'), keep = [];
  for (const l of lines) { if (/^On .{5,200}wrote:\s*$/.test(l) || /^-{2,}\s*Original Message/i.test(l) || /^>/.test(l)) break; keep.push(l); }
  return keep.join('\n').trim().slice(0, 4000);
}

// Messages in the watched threads that someone else wrote and the student hasn't been told about yet.
export async function newReplies({ watched, notified = {}, me, access, fetchImpl = fetch }) {
  const out = [];
  for (const w of watched) {
    if (!w.threadId) continue;
    let t;
    try { t = await gmail(access, `threads/${encodeURIComponent(w.threadId)}?format=full`, fetchImpl); }
    catch (e) { if (e.status === 404) continue; throw e; }
    const told = new Set([...(notified[w.threadId] || []), ...(w.seen || [])]);
    for (const m of t.messages || []) {
      const from = header(m, 'from');
      if (told.has(m.id) || emailOnly(from) === me.toLowerCase() || (m.labelIds || []).includes('SENT')) continue;
      out.push({ threadId: w.threadId, id: m.id, from: niceName(from), subject: w.subject || header(m, 'subject'), snippet: (m.snippet || '').slice(0, 140), body: bodyText(m.payload) || (m.snippet || '') });
    }
  }
  return out;
}
