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
  resolveLineEditTarget,
  buildLineEditPreview,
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
} from './tools';
