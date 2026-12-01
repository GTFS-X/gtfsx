import { useStore } from '../../store';
import { undo, useHistoryUi } from '../../store/history';
import { Banner } from '../ui/Banner';
import {
  dismissFlexRouteTypeNotice,
  FLEX_ROUTE_TYPE_MIGRATION_LABEL,
  useFlexRouteTypeNotice,
} from '../../services/flexRouteTypeMigration';

/**
 * "Updated N flex route(s) to route type Bus (3)…" after the one-time on-open
 * migration (services/flexRouteTypeMigration.ts). Undo is offered only while the
 * migration is still the newest undo step, so the button can never revert some
 * later edit instead. A different feed load hides the notice.
 */
export function FlexRouteTypeNotice() {
  const notice = useFlexRouteTypeNotice((s) => s.notice);
  const feedLoadSeq = useStore((s) => s.feedLoadSeq);
  const undoLabel = useHistoryUi((s) => s.undoLabel);
  if (!notice || notice.feedLoadSeq !== feedLoadSeq) return null;

  const canUndo = undoLabel === FLEX_ROUTE_TYPE_MIGRATION_LABEL;
  const routes = notice.count === 1 ? 'flex route' : 'flex routes';
  return (
    <Banner
      variant="info"
      onDismiss={dismissFlexRouteTypeNotice}
      actions={
        canUndo ? (
          <button
            onClick={() => {
              undo();
              dismissFlexRouteTypeNotice();
            }}
            className="shrink-0 text-xs font-semibold px-3 py-1 rounded-md bg-white/70 hover:bg-white border border-current/20 whitespace-nowrap"
          >
            Undo
          </button>
        ) : undefined
      }
    >
      Updated {notice.count} {routes} to route type Bus (3) for GTFS validator compatibility.
    </Banner>
  );
}
