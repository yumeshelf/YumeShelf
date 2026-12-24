/**
 * Browser-safe save-patch DSL, bounded arithmetic evaluator, and pure field classifiers.
 * Contains zero Node, Electron, React, or DOM runtime imports.
 */

export {
  YUMESHELF_SAVE_PATCHER_SKILL,
  parseAndResolveSavePatchPayload,
  type SavePatchUpdate,
  type SavePatchError,
  type SavePatchParseResult,
} from './save-patch-dsl.js';

export {
  evaluateArithmeticExpression,
  type ArithmeticEvalResult,
  type ArithmeticEvalOptions,
} from './arithmetic-expression.js';

export {
  IMPORTANT_VARIABLE_IDS,
  isImportantField,
  isUnnamedField,
  isEmptyField,
} from './field-classifiers.js';
