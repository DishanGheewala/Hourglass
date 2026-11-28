// POST /api/gmail-link  { code }   -> saves long-term read-only Gmail access so reply alerts work when the app is closed.
// POST /api/gmail-link  { off: true } -> forgets it and tells Google to cancel it.
import { requireUser, readJson, sendError } from './_lib.js';
import { getData, patchData, hasServiceAccount } from './_fs.js';
import { exchangeCode, revokeToken, myAddress, hasClientSecret } from './_gmail.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const user = await requireUser(req);
    if (!hasServiceAccount()) throw Object.assign(new Error('Alerts are not switched on yet (SETUP.md, step 5).'), { status: 503 });
    const body = await readJson(req);
    if (body.off) {
      const s = (await getData(`secrets/${user.uid}`)) || {};
      if (s.gmailRefresh) await revokeToken(s.gmailRefresh);
      await patchData(`secrets/${user.uid}`, { gmailRefresh: '', email: '' });
      await patchData(`users/${user.uid}`, { gmailBg: false });
      return res.status(200).json({ ok: true });
    }
    if (!hasClientSecret()) throw Object.assign(new Error('Background email alerts are not switched on yet. The site owner needs to add GOOGLE_CLIENT_SECRET in Vercel (SETUP.md).'), { status: 503 });
    if (!body.code || typeof body.code !== 'string') throw Object.assign(new Error('Missing code.'), { status: 400 });
    let t;
    try { t = await exchangeCode(body.code); }
    catch (e) { throw Object.assign(new Error(`Google would not confirm that (${e.code || e.message}). Try again.`), { status: 400 }); }
    if (!t.refresh_token) throw Object.assign(new Error('Google did not give long-term access. Remove Hourglass at myaccount.google.com/permissions, then try again.'), { status: 400 });
    if (!String(t.scope || '').includes('gmail.readonly')) throw Object.assign(new Error('Please tick every permission box Google shows, then try again.'), { status: 400 });
    const email = await myAddress(t.access_token);
    await patchData(`secrets/${user.uid}`, { gmailRefresh: t.refresh_token, email, savedAt: Date.now() });
    await patchData(`users/${user.uid}`, { gmailBg: true });
    res.status(200).json({ ok: true });
  } catch (err) { sendError(res, err); }
}
