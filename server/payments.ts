import crypto from 'node:crypto';

export interface PayoutRequest {
  withdrawalId: string;
  userId: string;
  amount: number;
  currency: 'INR';
  method: 'upi' | 'bank_sandbox';
  payoutHandle: string;
  idempotencyKey: string;
}

export interface PayoutResult {
  providerRef: string;
  status: 'accepted' | 'duplicate' | 'rejected';
  idempotencyKey: string;
  mode: 'sandbox' | 'live';
  message: string;
}

export interface WebhookEventRecord {
  eventId: string;
  eventType: string;
  provider: string;
  idempotencyKey: string;
  withdrawalId: string;
  amount: number;
  currency: string;
  signatureValid: boolean;
  duplicate: boolean;
  outcome: 'processed' | 'duplicate_ignored' | 'signature_rejected';
  receivedAt: string;
}

export interface PaymentProvider {
  readonly name: string;
  readonly mode: 'sandbox' | 'live';
  initiatePayout(req: PayoutRequest): Promise<PayoutResult>;
  signPayload(rawBody: string): string;
  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean;
}

const MAX_EVENT_LOG = 50;
const providerMode: 'sandbox' | 'live' =
  process.env.PAYMENT_PROVIDER_MODE === 'live' ? 'live' : 'sandbox';

// Secrets come strictly from environment variables; in sandbox mode an ephemeral
// boot-time key keeps signature checks real without hardcoding secrets.
const webhookSecret =
  process.env.PAYMENT_WEBHOOK_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

const hasConfiguredWebhookSecret = Boolean(process.env.PAYMENT_WEBHOOK_SECRET?.trim());
const hasConfiguredApiKey = Boolean(process.env.PAYMENT_API_KEY?.trim());

const idempotencyStore = new Map<string, PayoutResult>();
const webhookIdempotencyKeys = new Set<string>();
const webhookEventLog: WebhookEventRecord[] = [];

function recordWebhookEvent(entry: WebhookEventRecord) {
  webhookEventLog.unshift(entry);
  if (webhookEventLog.length > MAX_EVENT_LOG) {
    webhookEventLog.length = MAX_EVENT_LOG;
  }
}

class SandboxPaymentProvider implements PaymentProvider {
  readonly name = 'sandbox_gateway';
  readonly mode: 'sandbox' | 'live' = providerMode;

  async initiatePayout(req: PayoutRequest): Promise<PayoutResult> {
    const existing = idempotencyStore.get(req.idempotencyKey);
    if (existing) {
      return {
        ...existing,
        status: 'duplicate',
        message: 'Idempotent replay detected; existing payout reference returned.',
      };
    }

    if (req.amount < 5 || req.amount > 100_000) {
      return {
        providerRef: '',
        status: 'rejected',
        idempotencyKey: req.idempotencyKey,
        mode: this.mode,
        message: 'Amount is outside permitted payout range (₹5 to ₹1,00,000).',
      };
    }

    const providerRef = `PAY-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const result: PayoutResult = {
      providerRef,
      status: 'accepted',
      idempotencyKey: req.idempotencyKey,
      mode: this.mode,
      message:
        this.mode === 'sandbox'
          ? 'Sandbox payout queued and ready for webhook confirmation.'
          : 'Live payout adapter invoked.',
    };

    idempotencyStore.set(req.idempotencyKey, result);
    return result;
  }

  signPayload(rawBody: string): string {
    return crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
    if (!signatureHeader || !/^[a-fA-F0-9]{64}$/.test(signatureHeader.trim())) {
      return false;
    }
    const expected = this.signPayload(rawBody);
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(signatureHeader.trim().toLowerCase(), 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
}

export const paymentProvider: PaymentProvider = new SandboxPaymentProvider();

export function getPaymentConfigSummary() {
  return {
    provider: paymentProvider.name,
    mode: paymentProvider.mode,
    webhookSecretConfigured: hasConfiguredWebhookSecret,
    apiKeyConfigured: hasConfiguredApiKey,
    totalEventsLogged: webhookEventLog.length,
    processedKeysCount: webhookIdempotencyKeys.size,
  };
}

export function getWebhookEvents(): WebhookEventRecord[] {
  return [...webhookEventLog];
}

export interface ProcessWebhookPayload {
  eventId: string;
  eventType: 'payout.settled' | 'payout.failed' | 'deposit.confirmed';
  idempotencyKey: string;
  withdrawalId: string;
  amount: number;
  currency: 'INR';
}

export function processSignedWebhook(
  rawBody: string,
  signatureHeader: string,
  parsed: ProcessWebhookPayload,
): { httpStatus: number; record: WebhookEventRecord; message: string } {
  const signatureValid = paymentProvider.verifyWebhookSignature(rawBody, signatureHeader);
  const now = new Date().toISOString();

  if (!signatureValid) {
    const rejectedRecord: WebhookEventRecord = {
      eventId: parsed.eventId,
      eventType: parsed.eventType,
      provider: paymentProvider.name,
      idempotencyKey: parsed.idempotencyKey,
      withdrawalId: parsed.withdrawalId,
      amount: parsed.amount,
      currency: parsed.currency,
      signatureValid: false,
      duplicate: false,
      outcome: 'signature_rejected',
      receivedAt: now,
    };
    recordWebhookEvent(rejectedRecord);
    return {
      httpStatus: 401,
      record: rejectedRecord,
      message: 'Invalid HMAC-SHA256 webhook signature.',
    };
  }

  if (webhookIdempotencyKeys.has(parsed.idempotencyKey)) {
    const dupRecord: WebhookEventRecord = {
      eventId: parsed.eventId,
      eventType: parsed.eventType,
      provider: paymentProvider.name,
      idempotencyKey: parsed.idempotencyKey,
      withdrawalId: parsed.withdrawalId,
      amount: parsed.amount,
      currency: parsed.currency,
      signatureValid: true,
      duplicate: true,
      outcome: 'duplicate_ignored',
      receivedAt: now,
    };
    recordWebhookEvent(dupRecord);
    return {
      httpStatus: 200,
      record: dupRecord,
      message: 'Duplicate idempotency key acknowledged without reprocessing.',
    };
  }

  webhookIdempotencyKeys.add(parsed.idempotencyKey);
  const processedRecord: WebhookEventRecord = {
    eventId: parsed.eventId,
    eventType: parsed.eventType,
    provider: paymentProvider.name,
    idempotencyKey: parsed.idempotencyKey,
    withdrawalId: parsed.withdrawalId,
    amount: parsed.amount,
    currency: parsed.currency,
    signatureValid: true,
    duplicate: false,
    outcome: 'processed',
    receivedAt: now,
  };
  recordWebhookEvent(processedRecord);
  return {
    httpStatus: 200,
    record: processedRecord,
    message: 'Webhook verified and processed.',
  };
}
