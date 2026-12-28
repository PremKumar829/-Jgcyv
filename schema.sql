-- TaskDesk Micro-Task Rewards & Admin Console
-- Reference PostgreSQL 16+ Relational Schema (DDL)
-- Note: Live preview persistence runs on Cloud Firestore with hardened rules.
-- Use this schema when migrating backend persistence to PostgreSQL.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TYPE user_role AS ENUM ('worker', 'admin');
CREATE TYPE task_status AS ENUM ('active', 'paused');
CREATE TYPE verification_mode AS ENUM ('sandbox_otp', 'signed_link');
CREATE TYPE submission_status AS ENUM ('claimed', 'submitted', 'expired', 'approved', 'rejected');
CREATE TYPE ledger_entry_type AS ENUM ('task_reward', 'payout_debit', 'adjustment');
CREATE TYPE withdrawal_status AS ENUM ('pending', 'approved', 'paid', 'rejected');

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_uid TEXT NOT NULL UNIQUE,
  display_name VARCHAR(100) NOT NULL,
  email VARCHAR(200) NOT NULL UNIQUE,
  language VARCHAR(5) NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  role user_role NOT NULL DEFAULT 'worker',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title VARCHAR(120) NOT NULL,
  description VARCHAR(600) NOT NULL,
  category VARCHAR(40) NOT NULL,
  reward_amount NUMERIC(10, 2) NOT NULL DEFAULT 5.00 CHECK (reward_amount > 0 AND reward_amount <= 500),
  verification_mode verification_mode NOT NULL DEFAULT 'sandbox_otp',
  expiry_seconds INTEGER NOT NULL DEFAULT 300 CHECK (expiry_seconds BETWEEN 60 AND 1800),
  max_claims INTEGER NOT NULL DEFAULT 50 CHECK (max_claims > 0),
  claimed_count INTEGER NOT NULL DEFAULT 0 CHECK (claimed_count >= 0),
  status task_status NOT NULL DEFAULT 'active',
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE verification_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_ref VARCHAR(128) NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id),
  task_id UUID NOT NULL REFERENCES tasks(id),
  mode verification_mode NOT NULL,
  code_hash TEXT NOT NULL, -- HMAC-SHA256 digest; never store raw secrets in logs
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id),
  user_id UUID NOT NULL REFERENCES users(id),
  reward_amount NUMERIC(10, 2) NOT NULL CHECK (reward_amount > 0),
  queue_position INTEGER NOT NULL CHECK (queue_position > 0),
  verification_mode verification_mode NOT NULL,
  verification_ref VARCHAR(128) NOT NULL,
  verification_proof VARCHAR(256) NOT NULL DEFAULT '',
  status submission_status NOT NULL DEFAULT 'claimed',
  review_note VARCHAR(300) NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_submissions_user_status ON submissions(user_id, status);
CREATE INDEX idx_submissions_task_created ON submissions(task_id, created_at DESC);

CREATE TABLE ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  entry_type ledger_entry_type NOT NULL,
  amount NUMERIC(10, 2) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  reference_id VARCHAR(128) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  description VARCHAR(240) NOT NULL,
  status VARCHAR(20) NOT NULL CHECK (status IN ('credited', 'settled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ledger_user_created ON ledger_entries(user_id, created_at DESC);

CREATE TABLE withdrawals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  amount NUMERIC(10, 2) NOT NULL CHECK (amount >= 5.00),
  method VARCHAR(20) NOT NULL CHECK (method IN ('upi', 'bank_sandbox')),
  payout_handle VARCHAR(120) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  provider_ref VARCHAR(128) NOT NULL DEFAULT '',
  status withdrawal_status NOT NULL DEFAULT 'pending',
  review_note VARCHAR(300) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_withdrawals_user_status ON withdrawals(user_id, status);

CREATE TABLE webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider VARCHAR(40) NOT NULL,
  event_id VARCHAR(128) NOT NULL UNIQUE,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  event_type VARCHAR(80) NOT NULL,
  signature_valid BOOLEAN NOT NULL,
  payload JSONB NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_uid TEXT NOT NULL,
  actor_email VARCHAR(200) NOT NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(40) NOT NULL,
  entity_id VARCHAR(128) NOT NULL,
  summary VARCHAR(300) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC);
