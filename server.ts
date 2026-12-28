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
  getPublicAppUrl,
  getTelegramStatus,
  isAuthorizedTelegramAdmin,
  sendBackupDocumentToGroup,
  sendChatMessage,
  sendGroupMessage,
  verifyTelegramWebhookSecret,
} from './server/telegram.ts';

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
  next();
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
    res.status(401).json({ error: 'Invalid Telegram webhook secret.' });
    return;
  }

  const message = req.body?.message;
  const text: string = typeof message?.text === 'string' ? message.text.trim() : '';
  const fromId = message?.from?.id;
  const chatId = message?.chat?.id;
  const chatType: string = typeof message?.chat?.type === 'string' ? message.chat.type : '';

  if (
    !text.startsWith('/') ||
    fromId === undefined ||
    chatId === undefined ||
    !/^-?\d+$/.test(String(chatId)) ||
    !/^\d+$/.test(String(fromId))
  ) {
    res.json({ ok: true });
    return;
  }

  const cmd = text.split(/\s+/)[0].split('@')[0].toLowerCase();
  const isAdminInGroup = isAuthorizedTelegramAdmin(fromId, chatId);
  const appUrl = getPublicAppUrl();
  const openButton = appUrl ? [{ text: 'Open TaskDesk', url: appUrl }] : undefined;

  if (cmd === '/start' || cmd === '/help') {
    if (isAdminInGroup) {
      await sendGroupMessage(
        'TaskDesk Admin Group Commands:\n/stats — Show latest backup counts\n/backup — Instructions to trigger full JSON backup\n/restore — How to recover full data after a crash\n/admins — Show configured admin count\n\nUser commands: /task, /status, /wallet, /profile',
      );
    } else {
      const linkNote = appUrl ? `\n\nOpen: ${appUrl}` : '';
      await sendChatMessage(
        chatId,
        [
          'Welcome to TaskDesk!',
          'Use the web app to claim micro-tasks, track countdown timers, verify sandbox OTPs, and manage your ₹5 task rewards & UPI wallet.',
          '',
          'Commands:',
          '/task — View & claim available micro-tasks',
          '/status — Check active task status & timer',
          '/wallet — View balance & UPI withdrawal requests',
          '/profile — View member UID & language settings',
          '/help — Show this command menu',
        ].join('\n') + linkNote,
        openButton,
      );
    }
    res.json({ ok: true });
    return;
  }

  if (cmd === '/task' || cmd === '/claim') {
    await sendChatMessage(
      chatId,
      appUrl
        ? `Open TaskDesk → Bot tab → tap "Claim Task" to accept an available internal micro-task (₹5 reward on approval).\n\n${appUrl}`
        : 'Open TaskDesk → Bot tab → tap "Claim Task" to accept an available internal micro-task (₹5 reward on approval).',
      openButton,
    );
    res.json({ ok: true });
    return;
  }

  if (cmd === '/status') {
    await sendChatMessage(
      chatId,
      appUrl
        ? `Check your live task queue position, countdown timer, and approval status inside TaskDesk → Bot tab → Status.\n\n${appUrl}`
        : 'Check your live task queue position, countdown timer, and approval status inside TaskDesk → Bot tab → Status.',
      openButton,
    );
    res.json({ ok: true });
    return;
  }

  if (cmd === '/wallet') {
    await sendChatMessage(
      chatId,
      appUrl
        ? `View pending vs. approved INR balance, immutable ledger history, and UPI payout requests inside TaskDesk → Wallet.\n\n${appUrl}`
        : 'View pending vs. approved INR balance, immutable ledger history, and UPI payout requests inside TaskDesk → Wallet.',
      openButton,
    );
    res.json({ ok: true });
    return;
  }

  if (cmd === '/profile') {
    await sendChatMessage(
      chatId,
      appUrl
        ? `Sign in on TaskDesk → Bot tab → Profile to view your Member UID and switch between English & Hinglish.\n\n${appUrl}`
        : 'Sign in on TaskDesk → Bot tab → Profile to view your Member UID and switch between English & Hinglish.',
      openButton,
    );
    res.json({ ok: true });
    return;
  }

  // Admin backup & recovery commands strictly restricted to authorized admins inside TELEGRAM_BACKUP_GROUP_ID
  if (cmd === '/stats' || cmd === '/backup' || cmd === '/restore' || cmd === '/admins') {
    if (!isAdminInGroup) {
      if (chatType === 'private') {
        await sendChatMessage(chatId, 'This admin command only works inside the authorized private backup group.');
      }
      res.json({ ok: true });
      return;
    }

    if (cmd === '/stats') {
      if (!latestServerBackupMeta) {
        await sendGroupMessage('No backup snapshot recorded on this server boot yet. Run "Send Backup to Group" from Admin Panel -> Backup & Recovery.');
      } else {
        const c = latestServerBackupMeta.counts;
        await sendGroupMessage(
          `Latest Snapshot (${latestServerBackupMeta.exportedAt}):\nTasks: ${c.tasks ?? 0}\nSubmissions: ${c.submissions ?? 0}\nLedger: ${c.ledger ?? 0}\nWithdrawals: ${c.withdrawals ?? 0}\nAdmins: ${c.admins ?? 0}`,
        );
      }
    } else if (cmd === '/backup') {
      await sendGroupMessage(
        'To save a fresh full snapshot to this group, open Admin Panel -> Backup & Recovery -> Send Backup to Group (or Download JSON).',
      );
    } else if (cmd === '/restore') {
      await sendGroupMessage(
        'Crash Recovery: Download the latest taskdesk-backup-*.json file from this group, open Admin Panel -> Backup & Recovery -> Restore from JSON, preview counts, and click Confirm Restore.',
      );
    } else if (cmd === '/admins') {
      await sendGroupMessage(
        `Configured server admin emails: ${ADMIN_EMAIL_ALLOWLIST.size}. Manage multiple Firestore admins inside Admin Panel -> Admins.`,
      );
    }
    res.json({ ok: true });
    return;
  }

  if (chatType === 'private') {
    await sendChatMessage(
      chatId,
      'Unknown command. Send /help to see available TaskDesk commands.',
      openButton,
    );
  }

  res.json({ ok: true });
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
  });

  const shutdown = () => {
    const finish = () => process.exit(0);
    setTimeout(finish, 2000).unref();
    httpServer.close(() => {
      if (viteServer) {
        viteServer.close().finally(finish);
      } else {
        finish();
      }
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
