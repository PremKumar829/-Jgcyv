import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, X } from 'lucide-react';
import { formatINR } from '../lib/i18n';

interface UpiQrModalProps {
  title: string;
  payoutHandle: string;
  amount: number;
  referenceId: string;
  payeeName?: string;
  onClose?: () => void;
  inline?: boolean;
}

export function buildUpiUri(
  handle: string,
  amount: number,
  payeeName: string,
  note: string,
): string {
  const trimmed = handle.trim();
  // Safe URI construction: if the user pasted a upi://pay link, only parse safe fields
  if (trimmed.toLowerCase().startsWith('upi://pay?')) {
    try {
      const parsed = new URL(trimmed);
      const pa = parsed.searchParams.get('pa')?.trim();
      if (pa) {
        const params = new URLSearchParams({
          pa,
          pn: payeeName.slice(0, 50),
          am: amount.toFixed(2),
          cu: 'INR',
          tn: note.slice(0, 50),
        });
        return `upi://pay?${params.toString()}`;
      }
    } catch {
      // Fallback to raw UPI handle parsing below
    }
  }

  const params = new URLSearchParams({
    pa: trimmed,
    pn: payeeName.slice(0, 50),
    am: amount.toFixed(2),
    cu: 'INR',
    tn: note.slice(0, 50),
  });
  return `upi://pay?${params.toString()}`;
}

export function UpiQrCard({
  title,
  payoutHandle,
  amount,
  referenceId,
  payeeName = 'TaskDesk User',
  onClose,
  inline = false,
}: UpiQrModalProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const upiUri = buildUpiUri(payoutHandle, amount, payeeName, `TaskDesk ${referenceId}`);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(upiUri, {
      width: 220,
      margin: 1,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (active) {
          setDataUrl(url);
          setError('');
        }
      })
      .catch(() => {
        if (active) setError('Could not generate QR preview for this UPI handle.');
      });
    return () => {
      active = false;
    };
  }, [upiUri]);

  useEffect(() => {
    if (inline || !onClose) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inline, onClose]);

  const handleCopyUpi = async () => {
    try {
      await navigator.clipboard.writeText(payoutHandle.trim());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const content = (
    <div className={inline ? 'bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3' : 'bg-white border border-slate-200 rounded-2xl p-6 max-w-sm w-full space-y-4 shadow-xl'}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {referenceId} · Pay {formatINR(amount)}
          </p>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            aria-label="Close QR"
            className="p-1 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-3 flex items-center justify-center">
        {error ? (
          <p className="text-xs text-red-700 text-center py-6">{error}</p>
        ) : dataUrl ? (
          <img
            src={dataUrl}
            alt={`UPI QR code for ${payoutHandle}`}
            className="w-44 h-44 object-contain"
          />
        ) : (
          <div className="w-44 h-44 bg-slate-100 rounded animate-pulse" />
        )}
      </div>

      <div className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2">
        <span className="font-mono text-xs text-slate-800 truncate">{payoutHandle}</span>
        <button
          type="button"
          onClick={handleCopyUpi}
          className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 shrink-0"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        Scan with PhonePe, Google Pay, or Paytm to pay <span className="font-mono text-slate-800">{formatINR(amount)}</span> manually, then enter the UTR number to mark this payout paid.
      </p>
    </div>
  );

  if (inline) return content;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Manual UPI QR Payment"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose) onClose();
      }}
    >
      {content}
    </div>
  );
}
