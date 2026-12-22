import { useEffect, useState } from 'react';
import { useLineEditReport } from '../../../services/lineEdit';

/**
 * After a line-edit Done: what happened beyond the geometry (trips kept or
 * not, stop distances re-measured or cleared). The feed-protection rule is to
 * report, never to change data silently — this is where the report lands.
 * Stays until dismissed or 15 s pass.
 */
export function LineEditReportToast() {
  const report = useLineEditReport((s) => s.report);
  const [hidden, setHidden] = useState<number | null>(null);

  useEffect(() => {
    if (!report) return;
    const t = setTimeout(() => setHidden(report.nonce), 15000);
    return () => clearTimeout(t);
  }, [report]);

  if (!report || hidden === report.nonce) return null;
  return (
    <div
      role="status"
      data-testid="line-edit-report"
      className="absolute bottom-16 left-1/2 -translate-x-1/2 z-10 w-[min(94vw,560px)] bg-white border border-sand rounded-xl shadow-lg px-3 py-2"
    >
      <div className="flex items-start gap-2">
        <div className="flex-1">
          <p className="text-xs font-heading font-bold text-dark-brown">{report.title}</p>
          <ul className="mt-1 list-disc pl-4 text-[11px] text-dark-brown space-y-0.5">
            {report.lines.map((l, i) => <li key={i}>{l}</li>)}
          </ul>
        </div>
        <button
          onClick={() => setHidden(report.nonce)}
          aria-label="Dismiss"
          className="text-warm-gray hover:text-dark-brown text-sm leading-none px-1"
        >
          ×
        </button>
      </div>
    </div>
  );
}
