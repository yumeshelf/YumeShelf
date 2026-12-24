import React, { useEffect, useRef, useState } from 'react';
import { evaluateArithmeticExpression } from '@yumeshelf/engine/save-patch';

export interface NumberInputProps {
  id?: string;
  label?: string;
  value: number;
  onChange: (val: number) => void;
  onUndo?: () => void;
  disabled?: boolean;
  invalidNumberText?: string;
  divideByZeroText?: string;
  delta?: React.ReactNode;
}

/**
 * Pure presentational numeric input maintaining local string drafting state so
 * negative signs, intermediate decimals, backspace clearing, and simple
 * arithmetic (+ - * /) remain intact while emitting valid numeric values live
 * on input so delta indicators and Save Changes unlock without requiring blur.
 */
export function NumberInput({
  id,
  label,
  value,
  onChange,
  onUndo,
  disabled = false,
  invalidNumberText = 'Invalid number',
  divideByZeroText = 'Cannot divide by 0',
  delta,
}: NumberInputProps): React.JSX.Element {
  const [draft, setDraft] = useState(String(value));
  const [draftError, setDraftError] = useState<string | null>(null);
  const lastCommittedRef = useRef(value);
  const baselineValueRef = useRef(value);
  const skipBlurCommitRef = useRef(false);
  const isComposingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (value === lastCommittedRef.current) {
      return;
    }
    lastCommittedRef.current = value;
    baselineValueRef.current = value;
    skipBlurCommitRef.current = false;
    setDraft(String(value));
    setDraftError(null);
  }, [value]);

  const handleRevert = () => {
    const revertTarget = baselineValueRef.current;
    skipBlurCommitRef.current = false;
    setDraft(String(revertTarget));
    setDraftError(null);
    if (revertTarget !== lastCommittedRef.current) {
      lastCommittedRef.current = revertTarget;
      onChange(revertTarget);
    }
    inputRef.current?.focus();
  };

  const handleCommit = (fromEnter = false) => {
    const evaluated = evaluateArithmeticExpression(draft);
    if (!evaluated.ok) {
      if (evaluated.reason === 'empty') {
        const revertTarget = baselineValueRef.current;
        skipBlurCommitRef.current = false;
        setDraft(String(revertTarget));
        setDraftError(null);
        if (revertTarget !== lastCommittedRef.current) {
          lastCommittedRef.current = revertTarget;
          onChange(revertTarget);
        }
        return;
      }
      skipBlurCommitRef.current = false;
      setDraftError(
        evaluated.reason === 'divide_by_zero' ? divideByZeroText : invalidNumberText
      );
      return;
    }

    const normalized = evaluated.value;
    skipBlurCommitRef.current = fromEnter;
    baselineValueRef.current = normalized;
    setDraft(String(normalized));
    setDraftError(null);
    if (normalized !== lastCommittedRef.current) {
      lastCommittedRef.current = normalized;
      onChange(normalized);
    }
  };

  return (
    <div className="data-value-wrapper">
      <div className="virtualized-table-number-input-wrapper">
        <input
          ref={inputRef}
          id={id}
          type="text"
          inputMode="decimal"
          className="virtualized-table-number-input"
          aria-label={label}
          aria-invalid={Boolean(draftError)}
          aria-describedby={draftError && id ? `${id}-error` : undefined}
          value={draft}
          disabled={disabled}
          onFocus={() => {
            baselineValueRef.current = value;
          }}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false;
          }}
          onChange={(e) => {
            const nextDraft = e.target.value;
            skipBlurCommitRef.current = false;
            setDraft(nextDraft);
            setDraftError(null);
            const evaluated = evaluateArithmeticExpression(nextDraft);
            if (evaluated.ok && evaluated.value !== lastCommittedRef.current) {
              lastCommittedRef.current = evaluated.value;
              onChange(evaluated.value);
            }
          }}
          onBlur={() => {
            if (skipBlurCommitRef.current) {
              skipBlurCommitRef.current = false;
              return;
            }
            handleCommit(false);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || isComposingRef.current) {
              return;
            }
            if (
              (e.ctrlKey || e.metaKey) &&
              !e.shiftKey &&
              !e.altKey &&
              e.key.toLowerCase() === 'z'
            ) {
              if (draft === String(value) && onUndo && !disabled) {
                e.preventDefault();
                onUndo();
              }
              return;
            }
            if (e.key === 'Enter') {
              handleCommit(true);
            }
          }}
        />
      </div>
      {draftError ? (
        <button
          type="button"
          id={id ? `${id}-error` : undefined}
          className="number-input-error"
          role="alert"
          title={`Click to revert to ${value}`}
          onClick={handleRevert}
        >
          {draftError}
        </button>
      ) : (
        delta
      )}
    </div>
  );
}

export interface TextInputProps {
  id?: string;
  label?: string;
  value: string;
  onChange: (val: string) => void;
  disabled?: boolean;
}

/**
 * Pure presentational text input for string save fields.
 */
export function TextInput({
  id,
  label,
  value,
  onChange,
  disabled = false,
}: TextInputProps): React.JSX.Element {
  return (
    <input
      id={id}
      type="text"
      className="virtualized-table-text-input"
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export interface CheckboxSwitchProps {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  isTranslated?: boolean;
  badge?: React.ReactNode;
  delta?: React.ReactNode;
}

/**
 * Pure presentational boolean switch control matching `.checkbox-row` styles.
 */
export function CheckboxSwitch({
  id,
  label,
  checked,
  onChange,
  disabled = false,
  isTranslated = false,
  badge,
  delta,
}: CheckboxSwitchProps): React.JSX.Element {
  return (
    <div className="checkbox-row">
      <div className="checkbox-row-text">
        {badge}
        <label
          htmlFor={id}
          className={isTranslated ? 'data-label is-translated' : 'data-label'}
          data-tooltip={label}
          data-tooltip-compact="true"
        >
          {label}
        </label>
      </div>
      {delta}
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </div>
  );
}
