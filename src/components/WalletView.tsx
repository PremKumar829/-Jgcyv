import { useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, QrCode, Wallet } from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  type AppSettings,
  type LedgerEntryRecord,
  type PaymentMethod,
  type UserProfile,
  type WalletSummary,
  type WithdrawalRecord,
} from '../types';
import { formatINR } from '../lib/i18n';
import { createWithdrawalRequest } from '../lib/dataService';
import { UpiQrCard } from './UpiQrModal';

interface WalletViewProps {
  user: User | null;
  profile: UserProfile | null;
  wallet: WalletSummary;
  ledger: LedgerEntryRecord[];
  withdrawals: WithdrawalRecord[];
  settings: AppSettings;
  onSignIn: () => void;
  onRefreshData: () => Promise<void>;
}

function formatDate(ts: { toDate?: () => Date } | null): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function WalletView({
  user,
  profile,
  wallet,
  ledger,
  withdrawals,
  settings,
  onSignIn,
  onRefreshData,
}: WalletViewProps) {
  const [amount, setAmount] = useState(String(settings.minWithdrawalAmount || 10));
  const [method, setMethod] = useState<PaymentMethod>('upi');
  const [payoutHandle, setPayoutHandle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [qrWithdrawal, setQrWithdrawal] = useState<WithdrawalRecord | null>(null);

  useEffect(() => {
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed < settings.minWithdrawalAmount) {
      setAmount(String(settings.minWithdrawalAmount || 10));
    }
  }, [settings.minWithdrawalAmount]);

  const userLedger = user ? ledger.filter((l) => l.userId === user.uid) : [];
  const userWithdrawals = user ? withdrawals.filter((w) => w.userId === user.uid) : [];

  const handleWithdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !profile) {
      onSignIn();
      return;
    }
    setNotice(null);
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount < settings.minWithdrawalAmount) {
      setNotice({
        tone: 'err',
        text: `Minimum withdrawal is ${formatINR(settings.minWithdrawalAmount)}.`,
      });
      return;
    }
    if (numAmount > wallet.approvedBalance) {
      setNotice({
        tone: 'err',
        text: `Insufficient approved balance (${formatINR(wallet.approvedBalance)} available).`,
      });
      return;
    }
    const cleanHandle = payoutHandle.trim();
    if (cleanHandle.length < 3) {
      setNotice({ tone: 'err', text: 'Enter a valid UPI ID or bank account reference.' });
      return;
    }
    if (
      method === 'upi' &&
      !cleanHandle.toLowerCase().startsWith('upi://pay?') &&
      !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$/.test(cleanHandle)
    ) {
      setNotice({
        tone: 'err',
        text: 'Enter a valid UPI ID (e.g. name@okaxis) or upi://pay?... link.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const created = await createWithdrawalRequest({
        user,
        profile,
        amount: numAmount,
        method,
        payoutHandle,
      });
      setPayoutHandle('');
      await onRefreshData();
      setNotice({
        tone: 'ok',
        text: `Withdrawal request ${created.id} submitted with idempotency key ${created.idempotencyKey}.`,
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Unable to submit withdrawal request.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (!user) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center max-w-lg mx-auto my-8 space-y-4">
        <Wallet className="w-9 h-9 text-slate-400 mx-auto" />
        <h2 className="text-xl font-semibold text-slate-900">Sign in to view your wallet</h2>
        <p className="text-sm text-slate-600">
          Track pending vs. approved balances, inspect immutable ₹5 ledger entries, and submit payout requests.
        </p>
        <button
          onClick={onSignIn}
          className="px-5 py-2.5 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors"
        >
          Sign in with Google
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Approved Balance</div>
          <div className="font-mono text-2xl font-semibold text-emerald-700 mt-1 tabular-nums">
            {formatINR(wallet.approvedBalance)}
          </div>
          <div className="text-xs text-slate-400 mt-1">Available to withdraw</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Pending Review</div>
          <div className="font-mono text-2xl font-semibold text-amber-700 mt-1 tabular-nums">
            {formatINR(wallet.pendingBalance)}
          </div>
          <div className="text-xs text-slate-400 mt-1 tabular-nums">
            {wallet.pendingCount} task(s) in queue
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Total Earned</div>
          <div className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">
            {formatINR(wallet.totalEarned)}
          </div>
          <div className="text-xs text-slate-400 mt-1 tabular-nums">
            {wallet.completedCount} approved task(s)
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Paid Out</div>
          <div className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">
            {formatINR(wallet.withdrawnTotal)}
          </div>
          <div className="text-xs text-slate-400 mt-1 tabular-nums">
            {formatINR(wallet.pendingWithdrawals)} pending payout
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-6 items-start">
        {/* Withdrawal Request Form */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Request Withdrawal</h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              Minimum payout {formatINR(settings.minWithdrawalAmount)} · Idempotency key auto-attached
            </p>
          </div>

          {notice && (
            <div
              className={`rounded-lg px-3 py-2.5 text-xs border ${
                notice.tone === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              {notice.text}
            </div>
          )}

          <form onSubmit={handleWithdraw} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Amount (INR)</label>
              <input
                type="number"
                min={settings.minWithdrawalAmount}
                step="1"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Payout Method</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setMethod('upi')}
                  className={`py-2 px-3 text-xs font-medium rounded-lg border transition-colors ${
                    method === 'upi'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  UPI ID / QR
                </button>
                <button
                  type="button"
                  onClick={() => setMethod('bank_sandbox')}
                  className={`py-2 px-3 text-xs font-medium rounded-lg border transition-colors ${
                    method === 'bank_sandbox'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  Bank (Manual)
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {method === 'upi' ? 'UPI ID (auto-generates QR for Admin)' : 'Bank Account / Handle'}
              </label>
              <input
                type="text"
                value={payoutHandle}
                onChange={(e) => setPayoutHandle(e.target.value)}
                placeholder={method === 'upi' ? 'name@okaxis or name@ybl' : 'AC-XXXX-1234 / IFSC'}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              />
            </div>

            {method === 'upi' && payoutHandle.includes('@') && Number(amount) >= 1 && (
              <UpiQrCard
                inline
                title="QR Preview for Admin"
                payoutHandle={payoutHandle}
                amount={Number(amount)}
                referenceId="PREVIEW"
                payeeName={profile?.displayName || 'TaskDesk User'}
              />
            )}

            <button
              type="submit"
              disabled={submitting || wallet.approvedBalance < settings.minWithdrawalAmount}
              className="w-full min-h-[42px] px-4 py-2 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors disabled:opacity-50"
            >
              {submitting ? 'Submitting...' : 'Submit Payout Request'}
            </button>
          </form>
        </section>

        {/* Tables */}
        <div className="space-y-6">
          {/* Withdrawal History */}
          <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Withdrawal Requests</h2>
              <span className="text-xs text-slate-500 tabular-nums">{userWithdrawals.length} records</span>
            </div>
            {userWithdrawals.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No withdrawal requests yet. Approved rewards accumulate in your balance until you request a payout.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-xs text-slate-500 font-medium">
                      <th className="py-2.5 px-5">Request</th>
                      <th className="py-2.5 px-4">Destination</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {userWithdrawals.map((wd) => (
                      <tr key={wd.id} className="hover:bg-slate-50">
                        <td className="py-3 px-5">
                          <div className="font-mono text-xs text-slate-900">{wd.id}</div>
                          <div className="text-xs text-slate-500 tabular-nums">{formatDate(wd.createdAt)}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-slate-800">{wd.payoutHandle}</span>
                            {wd.method === 'upi' && (
                              <button
                                type="button"
                                onClick={() => setQrWithdrawal(wd)}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:text-blue-800"
                              >
                                <QrCode className="w-3 h-3" />
                                QR
                              </button>
                            )}
                          </div>
                          <div className="text-xs text-slate-500">{wd.providerRef || `Key: ${wd.idempotencyKey}`}</div>
                        </td>
                        <td className="py-3 px-4 text-xs font-medium capitalize">
                          <span
                            className={
                              wd.status === 'paid' || wd.status === 'approved'
                                ? 'text-emerald-700'
                                : wd.status === 'rejected'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                            }
                          >
                            {wd.status}
                          </span>
                        </td>
                        <td className="py-3 px-5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {formatINR(wd.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Immutable Financial Ledger */}
          <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Wallet Ledger</h2>
              <span className="text-xs text-slate-500 tabular-nums">{userLedger.length} entries</span>
            </div>
            {userLedger.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Your ledger is empty. Every approved ₹5 micro-task and settled payout creates an immutable entry here.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-xs text-slate-500 font-medium">
                      <th className="py-2.5 px-5">Description</th>
                      <th className="py-2.5 px-4">Reference</th>
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {userLedger.map((entry) => {
                      const isCredit = entry.type !== 'payout_debit';
                      return (
                        <tr key={entry.id} className="hover:bg-slate-50">
                          <td className="py-3 px-5">
                            <div className="flex items-center gap-2">
                              {isCredit ? (
                                <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                              ) : (
                                <ArrowUpRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              )}
                              <span className="text-slate-900">{entry.description}</span>
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-500">
                            {entry.referenceId}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                            {formatDate(entry.createdAt)}
                          </td>
                          <td
                            className={`py-3 px-5 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                              isCredit ? 'text-emerald-700' : 'text-slate-700'
                            }`}
                          >
                            {isCredit ? '+' : '-'}{formatINR(entry.amount)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>

      {qrWithdrawal && (
        <UpiQrCard
          title="Your Withdrawal UPI QR"
          payoutHandle={qrWithdrawal.payoutHandle}
          amount={qrWithdrawal.amount}
          referenceId={qrWithdrawal.id}
          payeeName={qrWithdrawal.userName}
          onClose={() => setQrWithdrawal(null)}
        />
      )}
    </div>
  );
}
