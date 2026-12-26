'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const QRCode = require('qrcode');

const {
  SETTINGS,
  PACKAGES,
  PUBLIC_SPIN_REWARDS,
  DEMO_MODE,
  STAFF_PIN,
  PUBLIC_URL,
} = require('./src/config');
const { DB_PATH, loadDb, saveDb } = require('./src/db');
const loyalty = require('./src/loyalty');

const { AppError } = loyalty;

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const CHECKIN_SECRET = process.env.CHECKIN_SECRET || crypto.randomBytes(32).toString('hex');
const STAFF_SESSION_MS = 8 * 60 * 60 * 1000;
const LAN_BASES = getLanBases();
const staffSessions = new Map();
const sseClients = new Map();

const db = loadDb();
if (db.members.length === 0 && String(process.env.SEED_DEMO || 'true').toLowerCase() !== 'false') {
  loyalty.seedDemo(db);
  saveDb(db);
} else if (!fs.existsSync(DB_PATH)) {
  saveDb(db);
}

function getLanBases() {
  const found = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        const base = `http://${entry.address}:${PORT}`;
        if (!found.includes(base)) found.push(base);
      }
    }
  }
  return found;
}

function persist() {
  try {
    saveDb(db);
  } catch (error) {
    console.error('[db] save failed:', error.message);
  }
}

function requestOrigin(req) {
  const origin = req.headers.origin && req.headers.origin !== 'null' ? req.headers.origin : '';
  if (origin) return origin;
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  return `${proto}://${req.headers.host || `localhost:${PORT}`}`;
}

function allowedBases(req) {
  const allowed = new Set();
  if (PUBLIC_URL) {
    try { allowed.add(new URL(PUBLIC_URL).origin); } catch { /* ignore bad env value */ }
  }
  allowed.add(`http://localhost:${PORT}`);
  allowed.add(`http://127.0.0.1:${PORT}`);
  for (const base of LAN_BASES) allowed.add(base);
  try { allowed.add(new URL(requestOrigin(req)).origin); } catch { /* ignore */ }
  return allowed;
}

function pickBase(req, candidate) {
  const allowed = allowedBases(req);
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (['http:', 'https:'].includes(parsed.protocol) && allowed.has(parsed.origin)) {
        return parsed.origin;
      }
    } catch { /* fall through */ }
  }
  if (PUBLIC_URL) {
    try { return new URL(PUBLIC_URL).origin; } catch { /* fall through */ }
  }
  const origin = requestOrigin(req);
  try {
    if (allowed.has(new URL(origin).origin)) return new URL(origin).origin;
  } catch { /* fall through */ }
  return LAN_BASES[0] || origin;
}

/* ------------------------------------------------------------------ */
/* Check-in QR tokens & staff sessions                                 */
/* ------------------------------------------------------------------ */

function issueCheckinToken(ttlSeconds = SETTINGS.checkinTokenTtlSeconds) {
  const expiresAtMs = Date.now() + ttlSeconds * 1000;
  const payload = expiresAtMs.toString(36);
  const signature = crypto.createHmac('sha256', CHECKIN_SECRET).update(payload).digest('base64url');
  return {
    token: `${payload}.${signature}`,
    expiresAt: new Date(expiresAtMs).toISOString(),
    ttl: ttlSeconds,
  };
}

function verifyCheckinToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return { ok: false, reason: 'invalid' };
  const [payload, signature] = parts;
  const expected = crypto.createHmac('sha256', CHECKIN_SECRET).update(payload).digest('base64url');
  const givenBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (givenBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(givenBuffer, expectedBuffer)) {
    return { ok: false, reason: 'invalid' };
  }
  const expiresAtMs = parseInt(payload, 36);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, expiresAt: new Date(expiresAtMs).toISOString() };
}

function issueStaffToken() {
  const now = Date.now();
  for (const [token, expiry] of staffSessions) {
    if (expiry <= now) staffSessions.delete(token);
  }
  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = now + STAFF_SESSION_MS;
  staffSessions.set(token, expiresAt);
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

function authStaff(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const expiresAt = staffSessions.get(token);
  if (!token || !expiresAt || expiresAt <= Date.now()) {
    throw new AppError(401, 'Staff session expired. Enter the staff PIN again.', 'STAFF_AUTH');
  }
  return token;
}

function authMember(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const member = loyalty.findMemberByToken(db, token);
  if (!member) throw new AppError(401, 'Please sign in again to open your loyalty card.', 'AUTH');
  return member;
}

/* ------------------------------------------------------------------ */
/* Real-time updates (SSE)                                             */
/* ------------------------------------------------------------------ */

function broadcastMember(member) {
  const clients = sseClients.get(member.id);
  if (!clients || clients.size === 0) return;
  const payload = JSON.stringify(loyalty.sanitizeMember(member));
  for (const res of [...clients]) {
    try {
      res.write(`event: member\ndata: ${payload}\n\n`);
    } catch {
      clients.delete(res);
    }
  }
}

function registerSseClient(member, res) {
  if (!sseClients.has(member.id)) sseClients.set(member.id, new Set());
  sseClients.get(member.id).add(res);
  res.write(`event: member\ndata: ${JSON.stringify(loyalty.sanitizeMember(member))}\n\n`);
  return () => {
    const clients = sseClients.get(member.id);
    if (!clients) return;
    clients.delete(res);
    if (clients.size === 0) sseClients.delete(member.id);
  };
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, error) {
  if (res.writableEnded) return;
  if (error instanceof AppError) {
    sendJson(res, error.status, { error: error.message, code: error.code, ...(error.extra || {}) });
    return;
  }
  console.error('[server] unhandled error:', error);
  sendJson(res, 500, { error: 'Something went wrong on our side. Please try again.', code: 'SERVER_ERROR' });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new AppError(413, 'Request body is too large.', 'BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) { resolve({}); return; }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new AppError(400, 'Request body must be a JSON object.', 'BAD_JSON'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new AppError(400, 'Request body is not valid JSON.', 'BAD_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function findMemberByIdOr404(id) {
  const member = db.members.find((item) => item.id === id);
  if (!member) throw new AppError(404, 'Member not found.', 'MEMBER_NOT_FOUND');
  return member;
}

function publicConfig() {
  return {
    salon: {
      name: SETTINGS.salonName,
      shortName: SETTINGS.shortName,
      tagline: SETTINGS.tagline,
      stampsRequired: SETTINGS.stampsRequired,
      freeHaircutReward: SETTINGS.freeHaircutReward,
      checkinCooldownHours: SETTINGS.checkinCooldownHours,
      winbackDays: SETTINGS.winbackDays,
      rewardExpiryDays: SETTINGS.rewardExpiryDays,
      freeHaircutExpiryDays: SETTINGS.freeHaircutExpiryDays,
      birthdayRewardDays: SETTINGS.birthdayRewardDays,
      referralBonusStamps: SETTINGS.referralBonusStamps,
      welcomeSpin: SETTINGS.welcomeSpin,
    },
    packages: PACKAGES,
    spinRewards: PUBLIC_SPIN_REWARDS,
    demoMode: DEMO_MODE,
    publicUrl: PUBLIC_URL || null,
    lanBases: LAN_BASES,
    staffPinHint: DEMO_MODE ? STAFF_PIN : null,
    checkinTokenTtlSeconds: SETTINGS.checkinTokenTtlSeconds,
  };
}

/* ------------------------------------------------------------------ */
/* API router                                                          */
/* ------------------------------------------------------------------ */

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, name: SETTINGS.salonName, time: new Date().toISOString() });
    return;
  }

  if (method === 'GET' && pathname === '/api/config') {
    sendJson(res, 200, publicConfig());
    return;
  }

  if (method === 'GET' && pathname === '/api/qr') {
    const text = url.searchParams.get('text') || '';
    if (!text || text.length > 900) throw new AppError(400, 'QR text is required (900 characters max).', 'BAD_QR');
    const sizeRaw = Number(url.searchParams.get('size')) || 360;
    const size = Math.min(1200, Math.max(120, Math.round(sizeRaw)));
    const format = (url.searchParams.get('format') || 'png').toLowerCase();
    const download = url.searchParams.get('download') === '1' || url.searchParams.get('download') === 'true';
    const filename = (url.searchParams.get('filename') || 'jai-paul-salon-qr').replace(/[^a-zA-Z0-9_-]/g, '');

    if (format === 'svg') {
      const svg = await QRCode.toString(text, {
        type: 'svg',
        width: size,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#1A120B', light: '#FFFFFF' },
      });
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        ...(download ? { 'Content-Disposition': `attachment; filename="${filename}.svg"` } : {}),
      });
      res.end(svg);
      return;
    }

    const png = await QRCode.toBuffer(text, {
      type: 'png',
      width: size,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#1A120B', light: '#FFFFFF' },
    });
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': png.length,
      'Cache-Control': 'public, max-age=3600',
      ...(download ? { 'Content-Disposition': `attachment; filename="${filename}.png"` } : {}),
    });
    res.end(png);
    return;
  }

  /* ---------------- Member auth & profile ---------------- */

  if (method === 'POST' && pathname === '/api/members/join') {
    const body = await readJson(req);
    const { member, token, inviter } = loyalty.joinMember(db, body);
    persist();
    broadcastMember(member);
    if (inviter) broadcastMember(inviter);
    sendJson(res, 201, { token, member: loyalty.sanitizeMember(member) });
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/request-otp') {
    const body = await readJson(req);
    const { member, code } = loyalty.requestOtp(db, body.phone);
    persist();
    if (DEMO_MODE) console.log(`[otp] ${member.name} (${member.phone}) demo OTP: ${code}`);
    sendJson(res, 200, {
      sent: true,
      message: DEMO_MODE ? 'Demo mode: use the OTP shown below.' : 'OTP sent to your registered mobile number.',
      ...(DEMO_MODE ? { demoCode: code } : {}),
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/verify-otp') {
    const body = await readJson(req);
    const { member, token } = loyalty.verifyOtp(db, body.phone, body.code);
    persist();
    sendJson(res, 200, { token, member: loyalty.sanitizeMember(member) });
    return;
  }

  if (pathname === '/api/members/me' && method === 'GET') {
    const member = authMember(req);
    const changed = loyalty.refreshBenefits(db, member);
    if (changed.birthdayReward || changed.winbackReward) {
      persist();
      broadcastMember(member);
    }
    sendJson(res, 200, { member: loyalty.sanitizeMember(member) });
    return;
  }

  if (pathname === '/api/members/me' && method === 'PATCH') {
    const member = authMember(req);
    const body = await readJson(req);
    const payload = {};
    if (body.name !== undefined) payload.name = body.name;
    if (body.birthday !== undefined) payload.birthday = body.birthday;
    const beforeRewards = member.rewards.length;
    const changed = loyalty.updateProfile(db, member, payload);
    persist();
    broadcastMember(member);
    sendJson(res, 200, {
      member: loyalty.sanitizeMember(member),
      birthdayRewardUnlocked: Boolean(changed.birthdayReward) && member.rewards.length > beforeRewards,
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/members/me/spin') {
    const member = authMember(req);
    const result = loyalty.applySpin(db, member);
    loyalty.refreshBenefits(db, member);
    persist();
    broadcastMember(member);
    sendJson(res, 200, {
      prizeIndex: result.prizeIndex,
      prize: result.prize,
      member: loyalty.sanitizeMember(member),
    });
    return;
  }

  const buyPackageMatch = pathname.match(/^\/api\/members\/me\/packages\/([^/]+)\/buy$/);
  if (buyPackageMatch && method === 'POST') {
    const member = authMember(req);
    const body = await readJson(req);
    const packageId = decodeURIComponent(buyPackageMatch[1]);
    const purchase = loyalty.buyPackage(db, member, packageId, body.method || 'demo');
    persist();
    broadcastMember(member);
    sendJson(res, 200, {
      purchase,
      member: loyalty.sanitizeMember(member),
      message: `${purchase.name} activated. Your credits are ready to use.`,
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/members/me/notifications/read') {
    const member = authMember(req);
    let marked = 0;
    for (const note of member.notifications) {
      if (!note.read) { note.read = true; marked += 1; }
    }
    persist();
    broadcastMember(member);
    sendJson(res, 200, { marked, member: loyalty.sanitizeMember(member) });
    return;
  }

  if (method === 'GET' && pathname === '/api/members/stream') {
    const token = url.searchParams.get('token') || '';
    const member = loyalty.findMemberByToken(db, token);
    if (!member) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Unauthorized');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 5000\n\n');
    const unregister = registerSseClient(member, res);
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* close handler cleans up */ }
    }, 25000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unregister();
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/checkin') {
    const member = authMember(req);
    const body = await readJson(req);
    const verified = verifyCheckinToken(body.token);
    if (!verified.ok) {
      throw new AppError(
        400,
        verified.reason === 'expired'
          ? 'This stamp QR expired. Ask the salon team to refresh the QR on the counter screen.'
          : 'This stamp QR is not valid. Please scan the QR shown at the salon counter.',
        verified.reason === 'expired' ? 'CHECKIN_EXPIRED' : 'BAD_CHECKIN_TOKEN',
      );
    }
    const now = Date.now();
    const cooldownMs = SETTINGS.checkinCooldownHours * 60 * 60 * 1000;
    const lastCheckin = member.lastCheckinAt ? Date.parse(member.lastCheckinAt) : 0;
    if (now - lastCheckin < cooldownMs) {
      const nextAvailableAt = new Date(lastCheckin + cooldownMs).toISOString();
      const minutesLeft = Math.ceil((lastCheckin + cooldownMs - now) / 60000);
      const hoursLeft = Math.floor(minutesLeft / 60);
      const minsLeft = minutesLeft % 60;
      const waitText = hoursLeft > 0 ? `${hoursLeft}h ${minsLeft}m` : `${minsLeft}m`;
      throw new AppError(
        429,
        `You already collected a stamp recently. Next QR stamp unlocks in ${waitText}.`,
        'CHECKIN_COOLDOWN',
        { nextAvailableAt },
      );
    }

    member.lastCheckinAt = new Date(now).toISOString();
    const stampResult = loyalty.addStamp(db, member, { source: 'counter-qr', count: 1, grantsSpin: true, now });
    loyalty.refreshBenefits(db, member, { now });
    persist();
    broadcastMember(member);

    const rewardUnlocked = stampResult.completedCards > 0;
    const message = rewardUnlocked
      ? 'Card complete! Free Haircut unlocked + a Spin & Win is ready.'
      : `Stamp added — ${member.stamps}/${SETTINGS.stampsRequired}. Your Spin & Win is ready!`;
    sendJson(res, 200, {
      ok: true,
      stamp: true,
      spinEarned: true,
      rewardUnlocked,
      message,
      member: loyalty.sanitizeMember(member),
    });
    return;
  }

  /* ---------------- Staff portal ---------------- */

  if (method === 'POST' && pathname === '/api/staff/login') {
    const body = await readJson(req);
    const pin = String(body.pin || '').trim();
    if (!pin || pin !== STAFF_PIN) {
      throw new AppError(401, 'Incorrect staff PIN. Try again.', 'BAD_PIN');
    }
    const session = issueStaffToken();
    sendJson(res, 200, { staffToken: session.token, expiresAt: session.expiresAt });
    return;
  }

  if (pathname.startsWith('/api/staff/')) {
    const staffToken = authStaff(req);

    if (method === 'POST' && pathname === '/api/staff/logout') {
      staffSessions.delete(staffToken);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && pathname === '/api/staff/overview') {
      loyalty.refreshAll(db);
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const stats = loyalty.getStats(db);
      let members = db.members.map((member) => loyalty.summarizeMember(member));
      if (q) {
        members = members.filter((member) =>
          member.name.toLowerCase().includes(q)
          || member.phone.includes(q)
          || member.code.toLowerCase().includes(q));
      }
      members.sort((a, b) => {
        const aTime = Date.parse(a.lastVisitAt || a.createdAt || 0);
        const bTime = Date.parse(b.lastVisitAt || b.createdAt || 0);
        return bTime - aTime;
      });
      sendJson(res, 200, {
        stats,
        members,
        activity: db.activity.slice(0, 30),
        serverTime: new Date().toISOString(),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/staff/lookup') {
      loyalty.refreshAll(db);
      const query = url.searchParams.get('code') || url.searchParams.get('q') || '';
      const member = loyalty.findMemberByAny(db, query);
      if (!member) throw new AppError(404, 'No member found with that code, phone or name.', 'MEMBER_NOT_FOUND');
      sendJson(res, 200, { member: loyalty.sanitizeMember(member), summary: loyalty.summarizeMember(member) });
      return;
    }

    const actionMatch = pathname.match(/^\/api\/staff\/members\/([^/]+)\/(stamp|redeem-reward|use-package)$/);
    if (actionMatch && method === 'POST') {
      const member = findMemberByIdOr404(decodeURIComponent(actionMatch[1]));
      const action = actionMatch[2];
      const body = await readJson(req);

      if (action === 'stamp') {
        const result = loyalty.addStamp(db, member, { source: 'staff', count: 1, grantsSpin: true });
        loyalty.refreshBenefits(db, member);
        persist();
        broadcastMember(member);
        const message = result.completedCards > 0
          ? `Card complete — ${SETTINGS.freeHaircutReward} unlocked for ${loyalty.firstName(member.name)}!`
          : `Stamp added — ${member.stamps}/${SETTINGS.stampsRequired}. Spin & Win unlocked for ${loyalty.firstName(member.name)}.`;
        sendJson(res, 200, { member: loyalty.sanitizeMember(member), message, rewardUnlocked: result.completedCards > 0 });
        return;
      }

      if (action === 'redeem-reward') {
        if (!body.rewardId) throw new AppError(400, 'Choose a reward to redeem.', 'BAD_REWARD');
        const reward = loyalty.redeemReward(db, member, String(body.rewardId), 'Salon team');
        persist();
        broadcastMember(member);
        sendJson(res, 200, {
          member: loyalty.sanitizeMember(member),
          message: `Redeemed: ${reward.title}. The reward is marked used on ${loyalty.firstName(member.name)}'s card.`,
        });
        return;
      }

      if (action === 'use-package') {
        if (!body.purchaseId) throw new AppError(400, 'Choose a package first.', 'BAD_PACKAGE');
        const creditIndex = Number(body.creditIndex);
        const purchase = loyalty.usePackageCredit(db, member, String(body.purchaseId), creditIndex, 'Salon team');
        persist();
        broadcastMember(member);
        const remaining = loyalty.remainingPackageSessions(purchase);
        sendJson(res, 200, {
          member: loyalty.sanitizeMember(member),
          message: `Session redeemed from ${purchase.name}. ${remaining} session${remaining === 1 ? '' : 's'} left.`,
        });
        return;
      }
    }

    const detailMatch = pathname.match(/^\/api\/staff\/members\/([^/]+)$/);
    if (detailMatch && method === 'GET') {
      loyalty.refreshAll(db);
      const member = findMemberByIdOr404(decodeURIComponent(detailMatch[1]));
      sendJson(res, 200, { member: loyalty.sanitizeMember(member), summary: loyalty.summarizeMember(member) });
      return;
    }

    if (method === 'POST' && pathname === '/api/staff/winback/run') {
      const created = loyalty.processWinBacks(db);
      persist();
      for (const item of created) broadcastMember(item.member);
      sendJson(res, 200, {
        createdCount: created.length,
        created: created.map(({ member, reward }) => ({
          member: loyalty.summarizeMember(member),
          reward,
        })),
        stats: loyalty.getStats(db),
        message: created.length
          ? `${created.length} "We miss you" offer${created.length === 1 ? '' : 's'} created.`
          : 'No dormant members are eligible right now.',
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/staff/checkin-token') {
      const body = await readJson(req);
      const base = pickBase(req, body.base);
      const issued = issueCheckinToken();
      sendJson(res, 200, {
        ...issued,
        base,
        url: `${base}/?checkin=${encodeURIComponent(issued.token)}`,
      });
      return;
    }
  }

  throw new AppError(404, 'API route not found.', 'NOT_FOUND');
}

/* ------------------------------------------------------------------ */
/* Static files                                                        */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  const aliases = {
    '/': '/index.html',
    '/staff': '/staff.html',
    '/poster': '/poster.html',
    '/embed': '/index.html',
  };
  if (aliases[pathname]) pathname = aliases[pathname];

  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font-family:system-ui;padding:40px"><h1>404</h1><p>That page is not on the shelf. <a href="/">Back to Jai Paul Salon</a></p></body>');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    };
    if (ext === '.html') headers['Content-Security-Policy'] = 'frame-ancestors *';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => { if (!res.writableEnded) res.end(); });
    stream.pipe(res);
  });
}

/* ------------------------------------------------------------------ */
/* Server bootstrap                                                    */
/* ------------------------------------------------------------------ */

async function handleRequest(req, res) {
  const startedAt = Date.now();
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendJson(res, 400, { error: 'Bad request URL.', code: 'BAD_URL' });
    return;
  }

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (error) {
    sendError(res, error);
  } finally {
    if (process.env.LOG_REQUESTS === '1') {
      console.log(`[req] ${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - startedAt}ms`);
    }
  }
}

const server = http.createServer(handleRequest);
server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

function shutdown() {
  persist();
  try { server.close(); } catch { /* ignore */ }
  process.exit(0);
}

if (require.main === module) {
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`\nPort ${PORT} is already in use. Close the other app or run with another port:`);
      console.error(`  PowerShell:  $env:PORT=3001; npm start`);
      console.error(`  cmd:         set PORT=3001 && npm start\n`);
    } else {
      console.error('[server] failed to start:', error);
    }
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    console.log('');
    console.log('  JAI PAUL SALON — Loyalty Studio');
    console.log('  ─────────────────────────────────────────────');
    console.log(`  Customer site : http://localhost:${PORT}`);
    console.log(`  Staff console : http://localhost:${PORT}/staff`);
    console.log(`  QR poster     : http://localhost:${PORT}/poster`);
    for (const base of LAN_BASES) console.log(`  On your Wi-Fi : ${base}`);
    console.log(`  Database      : ${DB_PATH}`);
    if (DEMO_MODE) console.log(`  Demo staff PIN: ${STAFF_PIN}`);
    console.log('');
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { server, publicConfig };
