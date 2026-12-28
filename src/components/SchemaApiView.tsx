import { useEffect, useState } from 'react';
import { Copy, Check, Download } from 'lucide-react';
import { fetchPostgresSchema } from '../lib/api';

const ENDPOINTS = [
  { method: 'GET', path: '/api/health', auth: 'Public', limit: '180 / 15m', desc: 'Service readiness and payment adapter mode (no secrets).' },
  { method: 'GET', path: '/api/schema', auth: 'Public', limit: '180 / 15m', desc: 'Reference PostgreSQL 16+ normalized DDL schema.' },
  { method: 'POST', path: '/api/verify/issue', auth: 'Bearer JWT', limit: '30 / 5m', desc: 'Issues a time-limited sandbox OTP or HMAC-signed link challenge.' },
  { method: 'POST', path: '/api/verify/confirm', auth: 'Bearer JWT', limit: '30 / 5m', desc: 'Validates challenge proof with expiry, ownership, attempt cap, and replay lock.' },
  { method: 'POST', path: '/api/payouts/initiate', auth: 'Admin JWT', limit: '180 / 15m', desc: 'Triggers the payment provider adapter with idempotency key deduplication.' },
  { method: 'POST', path: '/api/webhooks/payments', auth: 'HMAC-SHA256', limit: '60 / 5m', desc: 'Verifies raw-body X-TaskDesk-Signature header and deduplicates callbacks.' },
  { method: 'POST', path: '/api/webhooks/simulate', auth: 'Admin JWT', limit: '180 / 15m', desc: 'Server-signed sandbox webhook simulation (valid, replay, invalid signature).' },
  { method: 'GET', path: '/api/webhooks/events', auth: 'Admin JWT', limit: '180 / 15m', desc: 'Lists recent verified and rejected webhook receipt records.' },
];

export function SchemaApiView() {
  const [sql, setSql] = useState('');
  const [dialect, setDialect] = useState('PostgreSQL 16+');
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchPostgresSchema()
      .then((res) => {
        setSql(res.sql);
        setDialect(res.dialect);
      })
      .catch(() => setSql('-- Schema could not be loaded right now.'))
      .finally(() => setLoading(false));
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(sql);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const handleDownload = () => {
    const blob = new Blob([sql], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'taskdesk-schema.sql';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* REST Endpoints */}
      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">REST & Webhook Endpoints</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Protected endpoints verify short-lived Firebase ID tokens via Authorization Bearer headers and enforce rate limiting.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-100 text-slate-500 font-medium">
                <th className="py-2.5 px-5">Method</th>
                <th className="py-2.5 px-4">Endpoint</th>
                <th className="py-2.5 px-4">Auth</th>
                <th className="py-2.5 px-4">Rate Limit</th>
                <th className="py-2.5 px-5">Purpose</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ENDPOINTS.map((ep) => (
                <tr key={ep.path} className="hover:bg-slate-50">
                  <td className="py-2.5 px-5 font-mono font-semibold text-slate-800">{ep.method}</td>
                  <td className="py-2.5 px-4 font-mono text-blue-700 whitespace-nowrap">{ep.path}</td>
                  <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">{ep.auth}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-500 tabular-nums whitespace-nowrap">{ep.limit}</td>
                  <td className="py-2.5 px-5 text-slate-600">{ep.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* PostgreSQL Reference DDL */}
      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">PostgreSQL Reference Schema</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {dialect} DDL matching the TaskDesk data model (live preview persists to Cloud Firestore with hardened security rules).
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-700"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy SQL'}
            </button>
            <button
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800"
            >
              <Download className="w-3.5 h-3.5" />
              Download .sql
            </button>
          </div>
        </div>
        <div className="bg-slate-950 text-slate-100 p-5 overflow-x-auto max-h-[520px] clean-scroll">
          {loading ? (
            <div className="text-xs text-slate-400 font-mono">Loading schema.sql...</div>
          ) : (
            <pre className="text-xs font-mono leading-relaxed">{sql}</pre>
          )}
        </div>
      </section>
    </div>
  );
}
