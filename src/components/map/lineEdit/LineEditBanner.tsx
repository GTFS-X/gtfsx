import { useMemo, useState, type ReactElement } from 'react';
import { useStore } from '../../../store';
import type { LineEditSession, TrimParams } from '../../../types/lineEdit';
import {
  cancelLineEdit,
  commitLineEdit,
  getLineEditTool,
  lineEditBlocker,
  lineEditIsStale,
  setLineEditParams,
} from '../../../services/lineEdit';
import { Segmented } from '../../ui/Segmented';
import { lineEditTargetLabel } from './lineEditLabel';

/**
 * Shared top-of-map banner for every line-edit tool: names the tool and the
 * target shape, gives the tool's one-line instruction, and offers Cancel /
 * Done (Esc cancels, handled in MapView). Tool-specific inputs render in the
 * card underneath via TOOL_CONTROLS. Same visual language as the edit_shape
 * and place_stop clusters.
 */
export function LineEditBanner({ session }: { session: LineEditSession }) {
  const shapes = useStore((s) => s.shapes);
  const trips = useStore((s) => s.trips);
  const routes = useStore((s) => s.routes);
  const [error, setError] = useState<string | null>(null);

  const def = getLineEditTool(session.tool);
  const label = useMemo(
    () => lineEditTargetLabel(session.target, shapes, trips, routes),
    [session.target, shapes, trips, routes],
  );
  const blocker = lineEditBlocker(session, shapes);
  const stale = lineEditIsStale(session, shapes);
  const Controls = TOOL_CONTROLS[session.tool];

  const onDone = () => {
    const r = commitLineEdit();
    setError(r.ok ? null : r.error);
  };

  return (
    <div
      className="absolute top-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-2 w-[min(92vw,600px)]"
      data-testid="line-edit-banner"
      // Clicks on the banner must never reach the map (a click there edits).
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="flex flex-wrap items-center justify-center gap-2">
        <div className="bg-coral text-white px-4 py-2 rounded-full text-[13px] font-heading font-semibold shadow-md flex items-center gap-2 text-center">
          <div className="w-2 h-2 bg-white rounded-full animate-pulse shrink-0" />
          <span data-testid="line-edit-title">{def.name}: {label}</span>
        </div>
        <button
          onClick={cancelLineEdit}
          title="Leave without changing the shape (Esc)"
          className="px-4 py-2 bg-white text-warm-gray rounded-full text-[13px] font-heading font-bold shadow-md hover:bg-sand transition-colors border border-sand"
        >
          Cancel
        </button>
        <button
          onClick={onDone}
          disabled={blocker !== null}
          title={blocker ?? `Apply the ${def.name.toLowerCase()} (undo with ⌘Z afterwards)`}
          className="px-4 py-2 bg-coral text-white rounded-full text-[13px] font-heading font-bold shadow-md hover:bg-[#d4603a] transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-coral"
        >
          Done
        </button>
      </div>
      <div className="bg-white rounded-xl shadow-lg border border-sand px-3 py-2 flex flex-col items-center gap-2 max-w-full">
        <p className="text-xs text-dark-brown text-center" data-testid="line-edit-instructions">
          {stale ? blocker : def.instructions(session as never)}
        </p>
        {Controls && <Controls session={session} />}
        {error && <p role="alert" className="text-xs text-red-600 text-center">{error}</p>}
        <p className="text-[10px] text-warm-gray">
          <kbd className="px-1 py-0.5 bg-cream rounded">Esc</kbd> cancels · <kbd className="px-1 py-0.5 bg-cream rounded">⌘Z</kbd> steps back · nothing changes until Done
        </p>
      </div>
    </div>
  );
}

function TrimControls({ session }: { session: LineEditSession }) {
  const params = session.params as TrimParams;
  return (
    <div className="flex items-center gap-2">
      <span className="text-[10px] font-semibold text-warm-gray uppercase tracking-wide">Keep</span>
      <Segmented
        aria-label="Side to keep"
        value={params.keep === 'start' ? 0 : 1}
        onChange={(i) => setLineEditParams<'trim'>({ ...params, keep: i === 0 ? 'start' : 'end' })}
        options={['Start side', 'End side']}
      />
    </div>
  );
}

const TOOL_CONTROLS: Partial<Record<LineEditSession['tool'], (p: { session: LineEditSession }) => ReactElement>> = {
  trim: TrimControls,
};
