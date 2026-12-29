import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type Request, type Response, type NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { getApps, getApp, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { z } from 'zod';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import {
  confirmVerificationChallenge,
  issueVerificationChallenge,
} from './server/verification.ts';
import {
  getPaymentConfigSummary,
  getWebhookEvents,
  paymentProvider,
  processSignedWebhook,
  type ProcessWebhookPayload,
} from './server/payments.ts';
import {
  fetchTelegramUserAvatarBytes,
  getTelegramBotDiagnostics,
  getTelegramStatus,
  registerTelegramWebhook,
  sendBackupDocumentToGroup,
  testBackupGroupConnection,
  verifyTelegramWebAppInitData,
  verifyTelegramWebhookSecret,
} from './server/telegram.ts';
import { handleTelegramWebhookUpdate } from './server/botHandler.ts';
import {
  adminBroadcastMaintenanceCountdown,
  adminCleanFinishedRooms,
  adminForceCloseRoom,
  adminForceStartRoom,
  adminResetLeaderboard,
  adminSendRoomNotice,
  adminSetPlayerBan,
  adminToggleRoomLock,
  adminUpdateConfig,
  adminUpdatePlayerPoints,
  attachGameWebSocketServer,
  getAdminAuditLog,
  getAdminConfigSnapshot,
  getAdminOverviewSnapshot,
  getAdminPlayersList,
  getAdminRoomsList,
  getLeaderboardSnapshot,
  getLobbySnapshot,
  getPartyVoiceRoomMeta,
} from './server/gameRooms.ts';
import {
  claimDailyBonus,
  createClan,
  createTournament,
  deleteCustomTrigger,
  DICE_SKIN_COSTS,
  getAutoModConfig,
  getEconomySnapshot,
  getPlayerMatchHistory,
  joinClan,
  joinTournament,
  leaveClan,
  listClans,
  listCustomTriggers,
  listTournaments,
  reportTournamentWinner,
  setCustomTrigger,
  THEME_COSTS,
  unlockOrSelectDiceSkin,
  unlockOrSelectTheme,
  updateAutoModConfig,
} from './server/featuresStore.ts';
import { sendGroupMessage } from './server/telegram.ts';
import {
  claimInitialAdminKey,
  createAdminSessionToken,
  getAdminAuthConfigSummary,
  isTelegramAdminUser,
  verifyAdminPanelKey,
  verifyAdminSessionToken,
} from './server/adminAuth.ts';
import {
  autoRestorePinnedBackupOnStartup,
  buildUnifiedBackupSnapshot,
  configureAutoBackup,
  getBackupDashboardState,
  getLatestBackupMeta,
  restoreFromJsonObject,
  restoreFromTelegramFileId,
  runTelegramBackupNow,
} from './server/backupStore.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
function resolvePort(): number {
  const portFlagIdx = process.argv.indexOf('--port');
  if (portFlagIdx !== -1 && process.argv[portFlagIdx + 1]) {
    const cliPort = Number(process.argv[portFlagIdx + 1]);
    if (Number.isInteger(cliPort) && cliPort > 0 && cliPort < 65536) return cliPort;
  }
  // In development default to 3000 (container sets PORT=8080 for an internal proxy).
  // In production (Cloud Run / Render), honor process.env.PORT.
  if (process.env.NODE_ENV === 'production') {
    const envPort = Number(process.env.PORT);
    if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) return envPort;
  }
  return 3000;
}

const PORT = resolvePort();
const BOOTSTRAPPED_ADMIN_EMAIL = 'devikhusbu862@gmail.com';
const EXTRA_ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const ADMIN_EMAIL_ALLOWLIST = new Set([BOOTSTRAPPED_ADMIN_EMAIL, ...EXTRA_ADMIN_EMAILS]);

// Initialize Firebase Admin solely for IAM-free cryptographic ID token verification
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

interface AuthenticatedRequest extends Request {
  user?: DecodedIdToken;
  adminActor?: string;
  rawBody?: string;
}

const app = express();
app.set('trust proxy', 1);

// Security headers (avoid X-Frame-Options so AI Studio iframe preview works cleanly)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Capture raw body strictly for webhook HMAC-SHA256 verification (allow up to 5mb for backup JSON exports)
app.use(
  express.json({
    limit: '5mb',
    verify: (req, _res, buf) => {
      (req as AuthenticatedRequest).rawBody = buf.toString('utf8');
    },
  }),
);

// Rate limiting middleware
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down and try again shortly.' },
});

const verifyLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Verification rate limit reached. Wait a few minutes before retrying.' },
});

const webhookLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Webhook rate limit exceeded.' },
});

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Empty token.' });
    return;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const user = req.user;
  const email = user?.email?.toLowerCase() || '';
  if (!user || user.email_verified !== true || !ADMIN_EMAIL_ALLOWLIST.has(email)) {
    res.status(403).json({ error: 'Administrator access required.' });
    return;
  }
  req.adminActor = email;
  next();
}

async function requireAnyAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const headerAuth = req.headers.authorization || '';
  const bearer = headerAuth.startsWith('Bearer ') ? headerAuth.slice(7).trim() : '';
  const adminHeader = typeof req.headers['x-admin-token'] === 'string' ? req.headers['x-admin-token'].trim() : '';
  const candidate = adminHeader || bearer;

  if (candidate) {
    const verifiedSession = verifyAdminSessionToken(candidate);
    if (verifiedSession) {
      req.adminActor = verifiedSession.actor;
      next();
      return;
    }
  }

  if (bearer) {
    try {
      const decoded = await adminAuth.verifyIdToken(bearer);
      const email = decoded.email?.toLowerCase() || '';
      if (decoded.email_verified === true && ADMIN_EMAIL_ALLOWLIST.has(email)) {
        req.user = decoded;
        req.adminActor = email;
        next();
        return;
      }
      res.status(403).json({ error: 'Administrator access required.' });
      return;
    } catch {
      // Fall through to 401
    }
  }

  res.status(401).json({ error: 'Admin authentication required.' });
}

// --- Schemas ---
const issueSchema = z.object({
  taskId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  mode: z.enum(['sandbox_otp', 'signed_link']),
  expirySeconds: z.number().int().min(60).max(1800).default(300),
});

const confirmSchema = z.object({
  taskId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  challengeRef: z.string().min(4).max(64).regex(/^[A-Z0-9-]+$/),
  proofValue: z.string().min(4).max(200),
});

const initiatePayoutSchema = z.object({
  withdrawalId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  userId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  amount: z.number().positive().max(100_000),
  method: z.enum(['upi', 'bank_sandbox']),
  payoutHandle: z.string().min(3).max(120),
  idempotencyKey: z.string().min(6).max(128).regex(/^[a-zA-Z0-9_-]+$/),
});

const webhookBodySchema = z.object({
  eventId: z.string().min(4).max(128),
  eventType: z.enum(['payout.settled', 'payout.failed', 'deposit.confirmed']),
  idempotencyKey: z.string().min(6).max(128),
  withdrawalId: z.string().min(1).max(128),
  amount: z.number().positive().max(100_000),
  currency: z.literal('INR'),
});

const simulateWebhookSchema = z.object({
  withdrawalId: z.string().min(1).max(128).default('WD-SANDBOX-001'),
  idempotencyKey: z.string().min(6).max(128).optional(),
  amount: z.number().positive().max(100_000).default(25),
  eventType: z.enum(['payout.settled', 'payout.failed', 'deposit.confirmed']).default('payout.settled'),
  tamperSignature: z.boolean().default(false),
});

// --- Routes ---
app.get('/api/health', apiLimiter, (_req, res) => {
  res.json({
    ok: true,
    service: 'TaskDesk API',
    timestamp: new Date().toISOString(),
    payment: getPaymentConfigSummary(),
  });
});

app.get('/api/schema', apiLimiter, (_req, res) => {
  const schemaPath = path.resolve(__dirname, 'schema.sql');
  if (!schemaPath.startsWith(__dirname + path.sep) || !fs.existsSync(schemaPath)) {
    res.status(404).json({ error: 'Schema file not available.' });
    return;
  }
  const sql = fs.readFileSync(schemaPath, 'utf8');
  res.json({ filename: 'schema.sql', dialect: 'PostgreSQL 16+', sql });
});

app.post('/api/verify/issue', verifyLimiter, requireAuth, (req: AuthenticatedRequest, res) => {
  const parsed = issueSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid verification challenge request.' });
    return;
  }
  const result = issueVerificationChallenge({
    userId: req.user!.uid,
    taskId: parsed.data.taskId,
    mode: parsed.data.mode,
    expirySeconds: parsed.data.expirySeconds,
  });
  res.json(result);
});

app.post('/api/verify/confirm', verifyLimiter, requireAuth, (req: AuthenticatedRequest, res) => {
  const parsed = confirmSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid verification proof format.' });
    return;
  }
  const result = confirmVerificationChallenge(
    req.user!.uid,
    parsed.data.taskId,
    parsed.data.challengeRef,
    parsed.data.proofValue,
  );
  if (!result.verified) {
    const statusMap: Record<string, number> = {
      not_found: 404,
      ownership_mismatch: 403,
      expired: 410,
      already_used: 409,
      too_many_attempts: 429,
      invalid_proof: 400,
    };
    const statusCode = statusMap[result.reason || 'invalid_proof'] || 400;
    res.status(statusCode).json(result);
    return;
  }
  res.json(result);
});

app.post(
  '/api/payouts/initiate',
  apiLimiter,
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res) => {
    const parsed = initiatePayoutSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payout initiation payload.' });
      return;
    }
    const payoutResult = await paymentProvider.initiatePayout({
      ...parsed.data,
      currency: 'INR',
    });

    if (payoutResult.status === 'rejected') {
      res.status(400).json(payoutResult);
      return;
    }

    // In sandbox mode, also emit a verified webhook receipt for traceability
    if (payoutResult.status === 'accepted' && paymentProvider.mode === 'sandbox') {
      const eventPayload: ProcessWebhookPayload = {
        eventId: `EVT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        eventType: 'payout.settled',
        idempotencyKey: parsed.data.idempotencyKey,
        withdrawalId: parsed.data.withdrawalId,
        amount: parsed.data.amount,
        currency: 'INR',
      };
      const raw = JSON.stringify(eventPayload);
      const signature = paymentProvider.signPayload(raw);
      processSignedWebhook(raw, signature, eventPayload);
    }

    res.json(payoutResult);
  },
);

app.post('/api/webhooks/payments', webhookLimiter, (req: AuthenticatedRequest, res) => {
  const parsed = webhookBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid webhook payload structure.' });
    return;
  }
  const signatureHeader = String(req.headers['x-taskdesk-signature'] || '');
  const rawBody = req.rawBody || JSON.stringify(req.body);
  const outcome = processSignedWebhook(rawBody, signatureHeader, parsed.data);
  res.status(outcome.httpStatus).json({
    ok: outcome.httpStatus < 400,
    message: outcome.message,
    event: outcome.record,
  });
});

app.post(
  '/api/webhooks/simulate',
  apiLimiter,
  requireAuth,
  requireAdmin,
  (req: AuthenticatedRequest, res) => {
    const parsed = simulateWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid simulation parameters.' });
      return;
    }
    const idempotencyKey =
      parsed.data.idempotencyKey ||
      `IDEMP-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const eventPayload: ProcessWebhookPayload = {
      eventId: `EVT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      eventType: parsed.data.eventType,
      idempotencyKey,
      withdrawalId: parsed.data.withdrawalId,
      amount: parsed.data.amount,
      currency: 'INR',
    };
    const raw = JSON.stringify(eventPayload);
    const realSig = paymentProvider.signPayload(raw);
    const signatureToSend = parsed.data.tamperSignature
      ? '0'.repeat(64)
      : realSig;
    const result = processSignedWebhook(raw, signatureToSend, eventPayload);
    res.status(200).json({
      simulatedStatus: result.httpStatus,
      message: result.message,
      event: result.record,
      signaturePreview: `${signatureToSend.slice(0, 12)}...`,
    });
  },
);

app.get(
  '/api/webhooks/events',
  apiLimiter,
  requireAuth,
  requireAdmin,
  (_req, res) => {
    res.json({
      summary: getPaymentConfigSummary(),
      events: getWebhookEvents(),
    });
  },
);

// --- Telegram Backup Group & Disaster Recovery ---
let latestServerBackupMeta: { exportedAt: string; exportedBy: string; counts: Record<string, number> } | null = null;
const sendBackupSchema = z.object({
  filename: z.string().min(4).max(80).regex(/^[a-zA-Z0-9_.-]+$/),
  snapshot: z.object({
    version: z.literal('1.0'),
    app: z.literal('TaskDesk'),
    exportedAt: z.string(),
    exportedBy: z.string(),
    counts: z.record(z.string(), z.number()),
    data: z.record(z.string(), z.unknown()),
  }),
});

app.get('/api/telegram/status', apiLimiter, requireAuth, requireAdmin, (_req, res) => {
  res.json({
    ...getTelegramStatus(),
    latestBackup: latestServerBackupMeta,
    adminEmailsConfigured: ADMIN_EMAIL_ALLOWLIST.size,
  });
});

app.post('/api/backup/send-to-group', apiLimiter, requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const parsed = sendBackupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid backup snapshot format.' });
    return;
  }
  const { filename, snapshot } = parsed.data;
  const jsonContent = JSON.stringify(snapshot, null, 2);
  const c = snapshot.counts;
  const caption = [
    `TaskDesk Backup Snapshot`,
    `By: ${req.user?.email || snapshot.exportedBy}`,
    `Time: ${snapshot.exportedAt}`,
    `Tasks: ${c.tasks ?? 0} | Submissions: ${c.submissions ?? 0} | Ledger: ${c.ledger ?? 0} | Payouts: ${c.withdrawals ?? 0} | Admins: ${c.admins ?? 0}`,
    `Use this JSON file in Admin Panel -> Backup & Recovery to restore after a crash.`,
  ].join('\n');

  latestServerBackupMeta = {
    exportedAt: snapshot.exportedAt,
    exportedBy: req.user?.email || snapshot.exportedBy,
    counts: snapshot.counts,
  };

  const result = await sendBackupDocumentToGroup(filename, jsonContent, caption);
  if (!result.ok) {
    res.status(503).json({ error: result.error });
    return;
  }
  res.json({ ok: true, messageId: result.messageId, filename });
});

app.post('/api/telegram/webhook', webhookLimiter, async (req, res) => {
  const secretHeader = String(req.headers['x-telegram-bot-api-secret-token'] || '');
  if (!verifyTelegramWebhookSecret(secretHeader)) {
    const reason = !process.env.TELEGRAM_WEBHOOK_SECRET?.trim()
      ? 'TELEGRAM_WEBHOOK_SECRET env missing'
      : !secretHeader
        ? 'missing x-telegram-bot-api-secret-token header'
        : 'secret header mismatch';
    console.warn(`Telegram webhook rejected (401): ${reason}`);
    res.status(401).json({ error: 'Invalid Telegram webhook secret.' });
    return;
  }

  try {
    if (req.body && typeof req.body === 'object') {
      await handleTelegramWebhookUpdate(req.body as Record<string, unknown>, {
        adminEmailCount: ADMIN_EMAIL_ALLOWLIST.size,
        getLatestBackup: () => getLatestBackupMeta() || latestServerBackupMeta,
      });
    }
  } catch (err) {
    console.error('Telegram webhook handler error:', err instanceof Error ? err.message : 'unknown');
  }

  res.json({ ok: true });
});

// --- Telegram Mini App Verified Profile Auth & Avatar Proxy ---
const telegramAuthSchema = z.object({
  initData: z.string().min(10).max(8192),
});

app.post('/api/telegram/auth', verifyLimiter, (req, res) => {
  const parsed = telegramAuthSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Missing Telegram initData payload.' });
    return;
  }
  const verified = verifyTelegramWebAppInitData(parsed.data.initData);
  if (!verified.ok) {
    res.status(401).json({ ok: false, error: verified.error });
    return;
  }
  const user = verified.user;
  res.json({
    ok: true,
    user: {
      ...user,
      // Fall back to Bot API avatar proxy if initData omits photo_url
      photoUrl: user.photoUrl || `/api/telegram/avatar/${user.id}`,
    },
  });
});

app.get('/api/telegram/avatar/:userId', apiLimiter, async (req, res) => {
  const userId = String(req.params.userId || '').trim();
  if (!/^\d+$/.test(userId)) {
    res.status(400).json({ error: 'Invalid Telegram user ID.' });
    return;
  }
  const avatar = await fetchTelegramUserAvatarBytes(userId);
  if (!avatar) {
    res.status(404).json({ error: 'Profile picture not available.' });
    return;
  }
  res.setHeader('Content-Type', avatar.contentType);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(avatar.buffer);
});

// --- Multiplayer Games Auto-Fetch API ---
app.get('/api/games/rooms', apiLimiter, (_req, res) => {
  res.json(getLobbySnapshot());
});

app.get('/api/games/leaderboard', apiLimiter, (_req, res) => {
  res.json({ leaderboard: getLeaderboardSnapshot() });
});

// --- PlayArena Multi-Mode Admin Panel & Telegram Database Group API ---
const adminKeyLoginSchema = z.object({
  key: z.string().min(1).max(256),
});

const adminRoomNoticeSchema = z.object({
  text: z.string().min(1).max(140),
});

const adminBanSchema = z.object({
  targetId: z.string().min(1).max(48),
  banned: z.boolean(),
  reason: z.string().max(120).optional().default(''),
});

const adminPointsSchema = z.object({
  playerId: z.string().min(1).max(48),
  points: z.number().finite().min(0).max(100000),
});

const GAME_ID_ENUM = z.enum(['ludo', 'carrom', 'snakes', 'connect4', 'tictactoe', 'reaction', 'quiz']);

const adminConfigSchema = z.object({
  disabledGames: z.array(GAME_ID_ENUM).optional(),
  toggleGame: z
    .object({
      game: GAME_ID_ENUM,
      disabled: z.boolean(),
    })
    .optional(),
  announcement: z.string().max(180).nullable().optional(),
  chatEnabled: z.boolean().optional(),
});

const adminAutoBackupSchema = z.object({
  enabled: z.boolean(),
  intervalMinutes: z.number().int().refine((v) => v === 15 || v === 30 || v === 60),
});

const adminRestoreTgSchema = z.object({
  fileId: z.string().max(256).optional(),
});

app.get('/api/admin/auth/config', apiLimiter, (_req, res) => {
  res.json(getAdminAuthConfigSummary());
});

app.post('/api/admin/auth/setup', verifyLimiter, (req, res) => {
  const parsed = adminKeyLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Enter a passcode between 6 and 128 characters.' });
    return;
  }
  const claimed = claimInitialAdminKey(parsed.data.key);
  if (!claimed.ok) {
    res.status(409).json({ ok: false, error: claimed.error });
    return;
  }
  const session = createAdminSessionToken('Admin (Setup)', 'setup');
  res.json({ ok: true, token: session.token, expiresAt: session.expiresAt, actor: 'Admin (Setup)', method: 'setup' });
});

app.post('/api/admin/auth/key', verifyLimiter, (req, res) => {
  const cfg = getAdminAuthConfigSummary();
  if (!cfg.hasAdminKey) {
    res.status(503).json({
      ok: false,
      error: 'ADMIN_PANEL_KEY is not configured yet. Set it in Render Environment or use first-run setup below.',
    });
    return;
  }
  const parsed = adminKeyLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Admin key is required.' });
    return;
  }
  const check = verifyAdminPanelKey(parsed.data.key);
  if (!check.ok) {
    res.status(401).json({ ok: false, error: 'Invalid admin key.' });
    return;
  }
  const actor = check.method === 'setup' ? 'Admin (Setup)' : 'Admin (Key)';
  const session = createAdminSessionToken(actor, check.method);
  res.json({ ok: true, token: session.token, expiresAt: session.expiresAt, actor, method: check.method });
});

app.post('/api/admin/auth/telegram', verifyLimiter, (req, res) => {
  const parsed = telegramAuthSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Missing Telegram initData.' });
    return;
  }
  const verified = verifyTelegramWebAppInitData(parsed.data.initData);
  if (!verified.ok) {
    res.status(401).json({ ok: false, error: verified.error });
    return;
  }
  if (!isTelegramAdminUser(verified.user.id)) {
    res.status(403).json({
      ok: false,
      error: `Telegram ID ${verified.user.id} is not in TELEGRAM_ADMIN_IDS.`,
    });
    return;
  }
  const actor = verified.user.username ? `@${verified.user.username}` : `TG-${verified.user.id}`;
  const session = createAdminSessionToken(actor, 'telegram');
  res.json({ ok: true, token: session.token, expiresAt: session.expiresAt, actor, method: 'telegram' });
});

app.get('/api/admin/dashboard', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const mem = process.memoryUsage();
  res.json({
    actor: req.adminActor || 'Admin',
    overview: getAdminOverviewSnapshot(),
    rooms: getAdminRoomsList(),
    players: getAdminPlayersList(),
    config: getAdminConfigSnapshot(),
    auditLog: getAdminAuditLog(),
    serverHealth: {
      uptimeSec: Math.round(process.uptime()),
      memoryMb: Math.round(mem.rss / (1024 * 1024)),
      nodeVersion: process.version,
    },
    telegramStatus: getTelegramStatus(),
    backup: getBackupDashboardState(),
    authConfig: getAdminAuthConfigSummary(),
  });
});

app.post('/api/admin/rooms/:roomId/close', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const ok = adminForceCloseRoom(String(req.params.roomId || ''), req.adminActor || 'Admin');
  if (!ok) {
    res.status(404).json({ ok: false, error: 'Room not found.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/admin/rooms/:roomId/start', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const result = adminForceStartRoom(String(req.params.roomId || ''), req.adminActor || 'Admin');
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

app.post('/api/admin/rooms/:roomId/notice', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = adminRoomNoticeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Enter a notice message (1–140 chars).' });
    return;
  }
  const ok = adminSendRoomNotice(String(req.params.roomId || ''), parsed.data.text, req.adminActor || 'Admin');
  if (!ok) {
    res.status(404).json({ ok: false, error: 'Room not found.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/admin/rooms/clean', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const removed = adminCleanFinishedRooms(req.adminActor || 'Admin');
  res.json({ ok: true, removed });
});

app.post('/api/admin/players/ban', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = adminBanSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid ban request.' });
    return;
  }
  const result = adminSetPlayerBan(
    parsed.data.targetId,
    parsed.data.banned,
    parsed.data.reason,
    req.adminActor || 'Admin',
  );
  res.json(result);
});

app.post('/api/admin/players/points', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = adminPointsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid points value (0–100000).' });
    return;
  }
  const result = adminUpdatePlayerPoints(parsed.data.playerId, parsed.data.points, req.adminActor || 'Admin');
  if (!result.ok) {
    res.status(404).json(result);
    return;
  }
  res.json(result);
});

app.post('/api/admin/leaderboard/reset', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const cleared = adminResetLeaderboard(req.adminActor || 'Admin');
  res.json({ ok: true, cleared });
});

app.post('/api/admin/config', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = adminConfigSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid config update.' });
    return;
  }
  const config = adminUpdateConfig(parsed.data, req.adminActor || 'Admin');
  res.json({ ok: true, config });
});

app.post('/api/admin/backup/now', apiLimiter, requireAnyAdmin, async (req: AuthenticatedRequest, res) => {
  const result = await runTelegramBackupNow(req.adminActor || 'Admin', { pin: true, source: 'manual' });
  if (!result.ok) {
    res.status(503).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, entry: result.entry, backup: getBackupDashboardState() });
});

app.post('/api/admin/backup/test-ping', apiLimiter, requireAnyAdmin, async (_req, res) => {
  const result = await testBackupGroupConnection();
  if (!result.ok) {
    res.status(503).json(result);
    return;
  }
  res.json(result);
});

app.get('/api/admin/telegram/diagnose', apiLimiter, requireAnyAdmin, async (_req, res) => {
  const diag = await getTelegramBotDiagnostics();
  if (!diag.ok) {
    res.status(503).json(diag);
    return;
  }
  res.json(diag);
});

app.post('/api/admin/telegram/set-webhook', apiLimiter, requireAnyAdmin, async (_req, res) => {
  const result = await registerTelegramWebhook();
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  const diag = await getTelegramBotDiagnostics();
  res.json({ ok: true, webhookUrl: result.webhookUrl, diagnostics: diag.ok ? diag : null });
});

app.post('/api/admin/backup/auto', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = adminAutoBackupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Interval must be 15, 30, or 60 minutes.' });
    return;
  }
  const backup = configureAutoBackup(parsed.data.enabled, parsed.data.intervalMinutes, req.adminActor || 'Admin');
  res.json({ ok: true, backup });
});

app.get('/api/admin/backup/download', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const snapshot = buildUnifiedBackupSnapshot(req.adminActor || 'Admin');
  const stamp = snapshot.exportedAt.replace(/[:.]/g, '-').slice(0, 19);
  const filename = `playarena-backup-${stamp}.json`;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(JSON.stringify(snapshot, null, 2));
});

app.post('/api/admin/backup/restore-telegram', apiLimiter, requireAnyAdmin, async (req: AuthenticatedRequest, res) => {
  const parsed = adminRestoreTgSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid Telegram file_id.' });
    return;
  }
  const result = await restoreFromTelegramFileId(parsed.data.fileId, req.adminActor || 'Admin');
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json({ ...result, backup: getBackupDashboardState() });
});

app.post('/api/admin/backup/restore-upload', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const body = req.body as { snapshot?: unknown };
  const candidate = body && typeof body === 'object' && 'snapshot' in body ? body.snapshot : req.body;
  const result = restoreFromJsonObject(candidate, req.adminActor || 'Admin', 'JSON Upload');
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json({ ...result, backup: getBackupDashboardState() });
});

// --- Economy, Themes, Clans, Rivalry History, Tournaments & Party Voice API ---
app.get('/api/features/me', apiLimiter, (req, res) => {
  const playerId = String(req.query.playerId || '').trim();
  if (!playerId || playerId.length > 48) {
    res.status(400).json({ ok: false, error: 'playerId required.' });
    return;
  }
  const name = typeof req.query.name === 'string' ? req.query.name.slice(0, 24) : undefined;
  const username = typeof req.query.username === 'string' ? req.query.username.slice(0, 32) : undefined;
  res.json({
    ok: true,
    economy: getEconomySnapshot(playerId, name, username),
    themeCosts: THEME_COSTS,
    diceSkinCosts: DICE_SKIN_COSTS,
    history: getPlayerMatchHistory(playerId),
    partyVoice: getPartyVoiceRoomMeta(),
  });
});

app.post('/api/features/daily-claim', apiLimiter, (req, res) => {
  const schema = z.object({ playerId: z.string().min(2).max(48), name: z.string().max(24).optional() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid player.' });
    return;
  }
  res.json(claimDailyBonus(parsed.data.playerId, parsed.data.name));
});

app.post('/api/features/theme', apiLimiter, (req, res) => {
  const schema = z.object({
    playerId: z.string().min(2).max(48),
    themeId: z.enum(['royal', 'wood', 'emerald', 'neon']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid theme request.' });
    return;
  }
  res.json(unlockOrSelectTheme(parsed.data.playerId, parsed.data.themeId));
});

app.post('/api/features/dice-skin', apiLimiter, (req, res) => {
  const schema = z.object({
    playerId: z.string().min(2).max(48),
    skinId: z.enum(['ivory', 'ruby', 'obsidian', 'gold']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid dice skin request.' });
    return;
  }
  res.json(unlockOrSelectDiceSkin(parsed.data.playerId, parsed.data.skinId));
});

app.get('/api/clans', apiLimiter, (_req, res) => {
  res.json({ ok: true, clans: listClans() });
});

app.post('/api/clans/create', apiLimiter, (req, res) => {
  const schema = z.object({
    playerId: z.string().min(2).max(48),
    playerName: z.string().min(2).max(24),
    name: z.string().min(3).max(22),
    tag: z.string().min(2).max(5),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Enter squad name (3+ chars) and tag (2–5 chars).' });
    return;
  }
  const result = createClan(parsed.data.playerId, parsed.data.playerName, parsed.data.name, parsed.data.tag);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json({ ...result, clans: listClans() });
});

app.post('/api/clans/join', apiLimiter, (req, res) => {
  const schema = z.object({
    playerId: z.string().min(2).max(48),
    playerName: z.string().min(2).max(24),
    clanId: z.string().min(3).max(24),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid squad join request.' });
    return;
  }
  const result = joinClan(parsed.data.playerId, parsed.data.playerName, parsed.data.clanId);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json({ ...result, clans: listClans() });
});

app.post('/api/clans/leave', apiLimiter, (req, res) => {
  const schema = z.object({ playerId: z.string().min(2).max(48) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid player.' });
    return;
  }
  res.json({ ...leaveClan(parsed.data.playerId), clans: listClans() });
});

app.get('/api/tournaments', apiLimiter, (_req, res) => {
  res.json({ ok: true, tournaments: listTournaments() });
});

app.post('/api/tournaments/create', apiLimiter, (req, res) => {
  const schema = z.object({
    title: z.string().min(3).max(32),
    game: GAME_ID_ENUM,
    maxPlayers: z.union([z.literal(4), z.literal(8)]),
    creatorId: z.string().min(2).max(48),
    creatorName: z.string().min(2).max(24),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Enter tournament title (3+ chars).' });
    return;
  }
  const result = createTournament({
    title: parsed.data.title,
    game: parsed.data.game,
    maxPlayers: parsed.data.maxPlayers,
    createdBy: parsed.data.creatorName,
    creatorId: parsed.data.creatorId,
  });
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json({ ...result, tournaments: listTournaments() });
});

app.post('/api/tournaments/join', apiLimiter, (req, res) => {
  const schema = z.object({
    tournamentId: z.string().min(3).max(24),
    playerId: z.string().min(2).max(48),
    playerName: z.string().min(2).max(24),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid join request.' });
    return;
  }
  const result = joinTournament(parsed.data.tournamentId, parsed.data.playerId, parsed.data.playerName);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json({ ...result, tournaments: listTournaments() });
});

app.post('/api/tournaments/winner', apiLimiter, requireAnyAdmin, async (req, res) => {
  const schema = z.object({
    tournamentId: z.string().min(3).max(24),
    matchId: z.string().min(2).max(24),
    winnerId: z.string().min(2).max(48),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid winner payload.' });
    return;
  }
  const result = reportTournamentWinner(parsed.data.tournamentId, parsed.data.matchId, parsed.data.winnerId);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  if (result.champion && result.tournament) {
    void sendGroupMessage(
      `🏆 <b>TOURNAMENT CHAMPION</b>\n<blockquote>🎯 <b>${result.tournament.title}</b> (${result.tournament.game.toUpperCase()})\n👑 Winner: <b>${result.champion.name}</b>\n💰 Prize: +250 Coins · +200 XP</blockquote>`,
      { parseMode: 'HTML' },
    );
  }
  res.json({ ...result, tournaments: listTournaments() });
});

// Admin God-Mode extra routes
app.post('/api/admin/rooms/:roomId/lock', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const locked = Boolean((req.body as { locked?: boolean })?.locked);
  const ok = adminToggleRoomLock(String(req.params.roomId || ''), locked, req.adminActor || 'Admin');
  if (!ok) {
    res.status(404).json({ ok: false, error: 'Room not found.' });
    return;
  }
  res.json({ ok: true, locked });
});

app.post('/api/admin/maintenance-countdown', apiLimiter, requireAnyAdmin, (req: AuthenticatedRequest, res) => {
  const seconds = Number((req.body as { seconds?: number })?.seconds || 60);
  adminBroadcastMaintenanceCountdown(seconds, req.adminActor || 'Admin');
  res.json({ ok: true, seconds });
});

app.get('/api/admin/triggers', apiLimiter, requireAnyAdmin, (_req, res) => {
  res.json({ ok: true, triggers: listCustomTriggers(), autoMod: getAutoModConfig() });
});

app.post('/api/admin/triggers', apiLimiter, requireAnyAdmin, (req, res) => {
  const schema = z.object({ keyword: z.string().min(1).max(32), reply: z.string().min(1).max(260) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Keyword and reply required.' });
    return;
  }
  const result = setCustomTrigger(parsed.data.keyword, parsed.data.reply);
  res.status(result.ok ? 200 : 400).json({ ...result, triggers: listCustomTriggers() });
});

app.delete('/api/admin/triggers/:keyword', apiLimiter, requireAnyAdmin, (req, res) => {
  deleteCustomTrigger(String(req.params.keyword || ''));
  res.json({ ok: true, triggers: listCustomTriggers() });
});

app.post('/api/admin/automod', apiLimiter, requireAnyAdmin, (req, res) => {
  const patch = req.body as { enabled?: boolean; blockLinks?: boolean; welcomeNewMembers?: boolean };
  res.json({ ok: true, autoMod: updateAutoModConfig(patch || {}) });
});

// Return clean JSON 404 for unknown API endpoints
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Error handler (prevents leaking stack traces)
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Server error:', err.message);
  res.status(500).json({ error: 'Internal server error.' });
});

async function startServer() {
  const httpServer = http.createServer(app);
  const gameWss = attachGameWebSocketServer(httpServer);
  let viteServer: { close: () => Promise<void> } | null = null;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
        ws: false,
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`Failed to bind port ${PORT}:`, err.message);
    process.exit(1);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`TaskDesk server running on http://localhost:${PORT} (0.0.0.0:${PORT})`);
    autoRestorePinnedBackupOnStartup().catch(() => {});
  });

  const shutdown = () => {
    const finish = () => process.exit(0);
    setTimeout(finish, 3500).unref();
    gameWss.close();
    const savePromise = getTelegramStatus().configured
      ? runTelegramBackupNow('Shutdown-AutoSave', { pin: true, source: 'auto' }).catch(() => {})
      : Promise.resolve();
    savePromise.finally(() => {
      httpServer.close(() => {
        if (viteServer) {
          viteServer.close().finally(finish);
        } else {
          finish();
        }
      });
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
