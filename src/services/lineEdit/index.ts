// Public API of the line-edit foundation. See types/lineEdit.ts for the model.
export {
  startLineEdit,
  setLineEditParams,
  lineEditMapClick,
  undoLineEditStep,
  redoLineEditStep,
  cancelLineEdit,
  commitLineEdit,
  lineEditBlocker,
  lineEditIsStale,
  lineEditImpact,
  lineEditContext,
  resolveLineEditTarget,
  buildLineEditPreview,
  useLineEditReport,
  DEFAULT_PICK_RADIUS_M,
  type LineEditCommitResult,
} from './session';
export {
  LINE_EDIT_TOOLS,
  getLineEditTool,
  endpointFeatures,
  trimTool,
  type LineEditToolDef,
  type LineEditPreviewFeature,
  type LineEditPreviewRole,
  type LineEditContext,
} from './tools';
export {
  verticesTool,
  extendTool,
  reverseTool,
  simplifyTool,
  extendPath,
  updateExtend,
  SIMPLIFY_PRESETS_M,
  SIMPLIFY_MAX_M,
} from './singleShapeTools';
