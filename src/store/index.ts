import { create } from 'zustand';
import { immerWithHistory } from './historyMiddleware';
import { bindHistory, onFeedLoad } from './history';
import { createAgencySlice, type AgencySlice } from './agencySlice';
import { createCalendarSlice, type CalendarSlice } from './calendarSlice';
import { createRouteSlice, type RouteSlice } from './routeSlice';
import { createStopSlice, type StopSlice } from './stopSlice';
import { createTripSlice, type TripSlice } from './tripSlice';
import { createShapeSlice, type ShapeSlice } from './shapeSlice';
import { createFareSlice, type FareSlice } from './fareSlice';
import { createFeedInfoSlice, type FeedInfoSlice } from './feedInfoSlice';
import { createValidationSlice, type ValidationSlice } from './validationSlice';
import { createUISlice, type UISlice } from './uiSlice';
import { createProjectSlice, type ProjectSlice } from './projectSlice';
import { createCoverageSlice, type CoverageSlice } from './coverageSlice';
import { createFlexSlice, type FlexSlice } from './flexSlice';
import { createAuthSlice, type AuthSlice } from './authSlice';
import { createFeedsSlice, type FeedsSlice } from './feedsSlice';
import { createOrgsSlice, type OrgsSlice } from './orgsSlice';
import { createTransferSlice, type TransferSlice } from './transferSlice';
import { createFrequenciesSlice, type FrequenciesSlice } from './frequenciesSlice';
import { createLevelsSlice, type LevelsSlice } from './levelsSlice';
import { createPathwaysSlice, type PathwaysSlice } from './pathwaysSlice';
import { createFareV2Slice, type FareV2Slice } from './fareV2Slice';
import { createFeaturesSlice, type FeaturesSlice } from './featuresSlice';
import { createVariantSlice, type VariantSlice } from './variantSlice';
import { createAccessIsochroneSlice, type AccessIsochroneSlice } from './accessIsochroneSlice';
import { createWalkshedProfileSlice, type WalkshedProfileSlice } from './walkshedProfileSlice';
import { createAssistantSlice, type AssistantSlice } from './assistantSlice';
import { createTranslationsSlice, type TranslationsSlice } from './translationsSlice';
import { createPreferencesSlice, type PreferencesSlice } from './preferencesSlice';
import { createPassthroughSlice, type PassthroughSlice } from './passthroughSlice';

export type AppStore = AgencySlice &
  CalendarSlice &
  RouteSlice &
  StopSlice &
  TripSlice &
  ShapeSlice &
  FareSlice &
  FeedInfoSlice &
  ValidationSlice &
  UISlice &
  ProjectSlice &
  CoverageSlice &
  FlexSlice &
  AuthSlice &
  FeedsSlice &
  OrgsSlice &
  TransferSlice &
  FrequenciesSlice &
  LevelsSlice &
  PathwaysSlice &
  FareV2Slice &
  FeaturesSlice &
  VariantSlice &
  AccessIsochroneSlice &
  WalkshedProfileSlice &
  AssistantSlice &
  TranslationsSlice &
  PassthroughSlice &
  PreferencesSlice;

// Zustand-immer slice composition: each create*Slice is typed against its
// own slice (e.g. `StateCreator<AgencySlice, ..., [], AgencySlice>`), but
// here we hand it the immer-middleware-wrapped setter for the full AppStore.
// The mismatch is intentional — slices only touch their own keys, but the
// types don't let us express that without a full mutator-type cascade.
// Casting through `any` is the canonical Zustand-with-slices workaround.
/* eslint-disable @typescript-eslint/no-explicit-any */
export const useStore = create<AppStore>()(
  immerWithHistory((...a) => ({
    ...(createAgencySlice as any)(...a),
    ...(createCalendarSlice as any)(...a),
    ...(createRouteSlice as any)(...a),
    ...(createStopSlice as any)(...a),
    ...(createTripSlice as any)(...a),
    ...(createShapeSlice as any)(...a),
    ...(createFareSlice as any)(...a),
    ...(createFeedInfoSlice as any)(...a),
    ...(createValidationSlice as any)(...a),
    ...(createUISlice as any)(...a),
    ...(createProjectSlice as any)(...a),
    ...(createCoverageSlice as any)(...a),
    ...(createFlexSlice as any)(...a),
    ...(createAuthSlice as any)(...a),
    ...(createFeedsSlice as any)(...a),
    ...(createOrgsSlice as any)(...a),
    ...(createTransferSlice as any)(...a),
    ...(createFrequenciesSlice as any)(...a),
    ...(createLevelsSlice as any)(...a),
    ...(createPathwaysSlice as any)(...a),
    ...(createFareV2Slice as any)(...a),
    ...(createFeaturesSlice as any)(...a),
    ...(createVariantSlice as any)(...a),
    ...(createAccessIsochroneSlice as any)(...a),
    ...(createWalkshedProfileSlice as any)(...a),
    ...(createAssistantSlice as any)(...a),
    ...(createTranslationsSlice as any)(...a),
    ...(createPassthroughSlice as any)(...a),
    ...(createPreferencesSlice as any)(...a),
  }))
);
/* eslint-enable @typescript-eslint/no-explicit-any */

// Wire the undo/redo history to the live store. The history module applies
// inverse/forward patches through these (it deliberately doesn't import the
// store directly, to stay independently testable and cycle-free).
bindHistory({
  getState: () => useStore.getState() as unknown as Record<string, unknown>,
  // History only ever applies a complete, patched state with replace=true.
  setState: (next, replace) =>
    useStore.setState(next as unknown as AppStore, replace),
});

// A new feed is going into the store: bump the feed-load counter and drop every
// analysis result, error and in-flight spinner that belonged to the outgoing
// feed. The analysis guard (analysisEpoch.ts) keys on feedLoadSeq, so a run
// still in flight for the old feed is dropped when it lands (C5-09). Done here,
// not in resetEditorState, because not every load path calls that reset.
onFeedLoad(() => {
  useStore.setState((s) => {
    s.feedLoadSeq += 1;
    s.coverageData = null;
    s.coverageError = null;
    s.isFetchingCoverage = false;
    s.accessResult = null;
    s.accessError = null;
    s.accessRunning = false;
    s.walkshedProfiles = null;
    s.walkshedProfileError = null;
    s.isProfilingWalksheds = false;
    // Per-route direction picks belong to the old feed's route ids.
    s.routeDirections = {};
  });
});

// Expose store and test runner for testing/debugging
if (typeof window !== 'undefined') {
  window.__gtfsStore = useStore;

  // Lazy-load test runner
  window.__runTests = async (zipPath?: string) => {
    const { runAllTests } = await import('../tests/feedTests');
    const path = zipPath || '/pittsburgh_gtfs.zip';
    console.log(`Fetching ${path}...`);
    const resp = await fetch(path);
    const blob = await resp.blob();
    const file = new File([blob], 'pittsburgh_gtfs.zip', { type: 'application/zip' });
    return runAllTests(file);
  };
}
