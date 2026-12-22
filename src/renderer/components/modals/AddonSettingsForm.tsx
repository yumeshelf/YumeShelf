import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AddonCleanOnExitGlobalMode,
  AddonConfigField,
  AddonItemCategorySpec,
  GameAddonCleanOnExitOverride,
  GameAddonItemsSnapshot,
  ManagedItemEntry,
} from '@yumeshelf/addons';
import {
  isAddonFieldVisible,
  resolveEffectiveCleanOnExit,
  type AddonVisibilityField,
} from '@yumeshelf/addons/capabilities';
import type { LocaleStrings } from '../../i18n/locale-strings';

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeSettingKey(key: string): boolean {
  const trimmed = key.trim();
  return (
    trimmed.length > 0 &&
    !FORBIDDEN_RECORD_KEYS.has(key) &&
    !FORBIDDEN_RECORD_KEYS.has(trimmed)
  );
}

export type AddonSettingsMap = Record<string, string | number | boolean>;

export interface AddonSettingsSavePayload {
  readonly settings: AddonSettingsMap;
  readonly cleanOnExit?: GameAddonCleanOnExitOverride;
}

type CleanOnExitDomValue = 'inherit' | 'off' | 'on';

function toCleanOnExitDomValue(raw?: GameAddonCleanOnExitOverride): CleanOnExitDomValue {
  if (raw === true) return 'on';
  if (raw === false) return 'off';
  return 'inherit';
}

function fromCleanOnExitDomValue(raw: CleanOnExitDomValue): GameAddonCleanOnExitOverride {
  if (raw === 'on') return true;
  if (raw === 'off') return false;
  return 'inherit';
}

export interface AddonSettingsFormProps {
  readonly addonId: string;
  readonly gameKey?: string;
  readonly isGameRunning?: boolean;
  readonly configSchema?: readonly AddonConfigField[];
  readonly itemsSchema?: readonly AddonItemCategorySpec[];
  readonly itemsSnapshot?: GameAddonItemsSnapshot;
  readonly initialSettings?: Readonly<Record<string, string | number | boolean>>;
  readonly showCleanOnExitControl?: boolean;
  readonly manifestCleanOnExitDefault?: boolean;
  readonly globalCleanOnExitMode?: AddonCleanOnExitGlobalMode;
  readonly initialCleanOnExit?: GameAddonCleanOnExitOverride;
  readonly strings: LocaleStrings;
  readonly onSaveSettings: (payload: AddonSettingsSavePayload) => Promise<boolean>;
}

function formatTemplate(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce(
    (acc, [key, value]) => acc.replaceAll(`{${key}}`, value),
    template
  );
}

function buildInitialValues(
  schema: readonly AddonConfigField[] | undefined,
  initialSettings: Readonly<Record<string, string | number | boolean>> | undefined
): AddonSettingsMap {
  const result: AddonSettingsMap = {};
  if (schema) {
    for (const field of schema) {
      if (!isSafeSettingKey(field.key)) continue;
      if (field.default !== undefined) {
        result[field.key] = field.default;
      } else if (field.type === 'boolean') {
        result[field.key] = false;
      } else if (field.type === 'number') {
        result[field.key] = 0;
      } else if (field.type === 'select') {
        result[field.key] = field.options?.[0] ?? '';
      } else {
        result[field.key] = '';
      }
    }
  }
  if (initialSettings) {
    for (const [k, v] of Object.entries(initialSettings)) {
      if (!isSafeSettingKey(k)) continue;
      if (
        typeof v === 'string' ||
        typeof v === 'boolean' ||
        (typeof v === 'number' && Number.isFinite(v))
      ) {
        result[k] = v;
      }
    }
  }
  return result;
}

export function validateRawSettingsJson(
  rawText: string,
  schema: readonly AddonConfigField[] | undefined,
  strings: LocaleStrings,
  dynamicOptionsByKey?: Readonly<Record<string, readonly string[]>>
): { readonly ok: true; readonly settings: AddonSettingsMap } | { readonly ok: false; readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: strings.addons_settings_error_invalid_json };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: strings.addons_settings_error_plain_object };
  }

  const schemaByKey = new Map<string, AddonConfigField>();
  if (schema) {
    for (const field of schema) {
      schemaByKey.set(field.key, field);
    }
  }

  const record = parsed as Record<string, unknown>;
  const clean: AddonSettingsMap = {};

  for (const key of Object.getOwnPropertyNames(record)) {
    if (!isSafeSettingKey(key)) {
      return {
        ok: false,
        error: formatTemplate(strings.addons_settings_error_unsafe_key, { key }),
      };
    }

    const value = record[key];
    const isValidPrimitive =
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value));
    if (!isValidPrimitive) {
      return {
        ok: false,
        error: formatTemplate(strings.addons_settings_error_invalid_value, { key }),
      };
    }

    const field = schemaByKey.get(key);
    if (field) {
      if (field.type === 'boolean' && typeof value !== 'boolean') {
        return {
          ok: false,
          error: formatTemplate(strings.addons_settings_error_invalid_value, { key }),
        };
      }
      if (field.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
        return {
          ok: false,
          error: formatTemplate(strings.addons_settings_error_invalid_value, { key }),
        };
      }
      if (field.type === 'string' && typeof value !== 'string') {
        return {
          ok: false,
          error: formatTemplate(strings.addons_settings_error_invalid_value, { key }),
        };
      }
      if (field.type === 'select') {
        const isDynamicSelect = Boolean(
          dynamicOptionsByKey &&
            Object.prototype.hasOwnProperty.call(dynamicOptionsByKey, field.key)
        );
        const allowedOptions = isDynamicSelect
          ? dynamicOptionsByKey![field.key]
          : field.options;
        const isEmptyDynamic = isDynamicSelect && value === '';
        if (
          typeof value !== 'string' ||
          (!isEmptyDynamic && allowedOptions && !allowedOptions.includes(value))
        ) {
          return {
            ok: false,
            error: formatTemplate(strings.addons_settings_error_invalid_value, { key }),
          };
        }
      }
    }

    clean[key] = value;
  }

  return { ok: true, settings: clean };
}

export function AddonSettingsForm({
  addonId,
  gameKey,
  isGameRunning = false,
  configSchema,
  itemsSchema,
  itemsSnapshot,
  initialSettings,
  showCleanOnExitControl = false,
  manifestCleanOnExitDefault,
  globalCleanOnExitMode,
  initialCleanOnExit,
  strings,
  onSaveSettings,
}: AddonSettingsFormProps): React.ReactElement {
  const initialValues = useMemo(
    () => buildInitialValues(configSchema, initialSettings),
    [configSchema, initialSettings]
  );

  const dynamicItemsByKey = useMemo(() => {
    const map = new Map<string, readonly ManagedItemEntry[]>();
    if (itemsSchema) {
      for (const spec of itemsSchema) {
        if (spec.kind === 'directory-pattern' && spec.selectableAs) {
          const catSnapshot = itemsSnapshot?.categories.find(
            (c) => c.categoryId === spec.id
          );
          map.set(spec.selectableAs, catSnapshot?.items ?? []);
        }
      }
    }
    if (itemsSnapshot) {
      for (const cat of itemsSnapshot.categories) {
        if (cat.selectableAs && !map.has(cat.selectableAs)) {
          map.set(cat.selectableAs, cat.items);
        }
      }
    }
    return map;
  }, [itemsSchema, itemsSnapshot]);

  const dynamicOptionsByKey = useMemo(() => {
    if (dynamicItemsByKey.size === 0) return undefined;
    const record: Record<string, readonly string[]> = {};
    for (const [key, items] of dynamicItemsByKey.entries()) {
      record[key] = items.map((item) => item.id);
    }
    return record;
  }, [dynamicItemsByKey]);

  const fieldsByKey = useMemo(() => {
    const map = new Map<string, AddonVisibilityField>();
    if (configSchema) {
      for (const field of configSchema) {
        map.set(field.key, field);
      }
    }
    return map;
  }, [configSchema]);

  const [values, setValues] = useState<AddonSettingsMap>(initialValues);
  const [cleanOnExit, setCleanOnExit] = useState<CleanOnExitDomValue>(() =>
    toCleanOnExitDomValue(initialCleanOnExit)
  );
  const [isRawJsonMode, setIsRawJsonMode] = useState(false);
  const [rawJsonText, setRawJsonText] = useState(() => JSON.stringify(initialValues, null, 2));
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const isComposingRef = useRef(false);

  useEffect(() => {
    setValues(initialValues);
    setRawJsonText(JSON.stringify(initialValues, null, 2));
    setValidationError(null);
  }, [addonId, gameKey, initialValues]);

  useEffect(() => {
    setCleanOnExit(toCleanOnExitDomValue(initialCleanOnExit));
  }, [addonId, gameKey, initialCleanOnExit]);

  const isImeComposing = (e: React.KeyboardEvent): boolean =>
    Boolean(e.nativeEvent.isComposing || e.keyCode === 229 || isComposingRef.current);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if ((e.key === 'Enter' || e.key === 'Escape') && isImeComposing(e)) {
      e.preventDefault();
    }
  };

  if (!gameKey) {
    return (
      <div className="addons-empty-state" data-testid="addon-settings-no-game">
        {strings.addons_settings_no_game_context}
      </div>
    );
  }

  const handleToggleRawJson = () => {
    if (!isRawJsonMode) {
      setRawJsonText(JSON.stringify(values, null, 2));
      setValidationError(null);
      setIsRawJsonMode(true);
      return;
    }

    const validated = validateRawSettingsJson(
      rawJsonText,
      configSchema,
      strings,
      dynamicOptionsByKey
    );
    if (!validated.ok) {
      setValidationError(validated.error);
      return;
    }
    setValues(validated.settings);
    setValidationError(null);
    setIsRawJsonMode(false);
  };

  const handleFieldChange = (key: string, nextValue: string | number | boolean) => {
    setValues((prev) => {
      const updated = { ...prev, [key]: nextValue };
      setRawJsonText(JSON.stringify(updated, null, 2));
      return updated;
    });
    if (validationError) setValidationError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving || isGameRunning) return;

    let payloadToSave: AddonSettingsMap = values;
    if (isRawJsonMode) {
      const validated = validateRawSettingsJson(
        rawJsonText,
        configSchema,
        strings,
        dynamicOptionsByKey
      );
      if (!validated.ok) {
        setValidationError(validated.error);
        return;
      }
      payloadToSave = validated.settings;
      setValues(validated.settings);
    }

    setValidationError(null);
    setIsSaving(true);
    try {
      const savePayload: AddonSettingsSavePayload = showCleanOnExitControl
        ? {
            settings: payloadToSave,
            cleanOnExit: fromCleanOnExitDomValue(cleanOnExit),
          }
        : {
            settings: payloadToSave,
          };
      await onSaveSettings(savePayload);
    } finally {
      setIsSaving(false);
    }
  };

  const hasSchema = Boolean(configSchema && configSchema.length > 0);

  return (
    <form
      className="addons-settings-form"
      data-testid="addon-settings-form"
      onSubmit={(e) => void handleSubmit(e)}
      noValidate
    >
      <div className="addons-settings-toolbar">
        <button
          type="button"
          className={`addons-btn ${isRawJsonMode ? 'is-active' : ''}`}
          aria-pressed={isRawJsonMode}
          onClick={handleToggleRawJson}
        >
          {strings.addons_settings_raw_json}
        </button>
      </div>

      {isRawJsonMode ? (
        <div className="addons-form-field">
          <label htmlFor={`addon-raw-json-${addonId}`} className="addons-form-label">
            {strings.addons_settings_raw_json}
          </label>
          <textarea
            id={`addon-raw-json-${addonId}`}
            className="addons-form-textarea addons-settings-json-textarea"
            data-testid="addon-settings-raw-json-input"
            value={rawJsonText}
            onChange={(e) => {
              setRawJsonText(e.target.value);
              if (validationError) setValidationError(null);
            }}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onKeyDown={handleInputKeyDown}
          />
        </div>
      ) : !hasSchema ? (
        <div className="addons-empty-state" data-testid="addon-settings-no-schema">
          {strings.addons_settings_no_schema}
        </div>
      ) : (
        configSchema!
          .filter((field) => isAddonFieldVisible(field, values, fieldsByKey))
          .map((field) => {
          const inputId = `addon-setting-${addonId}-${field.key}`;
          const currentVal = values[field.key];

          if (field.type === 'boolean') {
            return (
              <div key={field.key} className="addons-form-field">
                <label className="addons-checkbox-label" htmlFor={inputId}>
                  <input
                    id={inputId}
                    type="checkbox"
                    checked={Boolean(currentVal)}
                    onChange={(e) => handleFieldChange(field.key, e.target.checked)}
                  />
                  <span>{field.label}</span>
                </label>
                {field.description && <span className="addons-row-notice">{field.description}</span>}
              </div>
            );
          }

          if (field.type === 'select') {
            const dynamicItems = dynamicItemsByKey.get(field.key);
            const currentStr = String(currentVal ?? '');
            if (dynamicItems !== undefined) {
              const hasCurrentInItems =
                currentStr !== '' && dynamicItems.some((item) => item.id === currentStr);
              return (
                <div key={field.key} className="addons-form-field">
                  <label htmlFor={inputId} className="addons-form-label">
                    {field.label}
                  </label>
                  <select
                    id={inputId}
                    className="addons-form-input"
                    value={currentStr}
                    onChange={(e) => handleFieldChange(field.key, e.target.value)}
                  >
                    <option value="">{strings.addons_settings_select_none}</option>
                    {currentStr !== '' && !hasCurrentInItems && (
                      <option value={currentStr}>
                        {formatTemplate(strings.addons_settings_select_missing, {
                          id: currentStr,
                        })}
                      </option>
                    )}
                    {dynamicItems.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                  {dynamicItems.length === 0 && (
                    <span className="addons-row-notice">
                      {strings.addons_settings_select_empty_hint}
                    </span>
                  )}
                  {field.description && (
                    <span className="addons-row-notice">{field.description}</span>
                  )}
                </div>
              );
            }

            return (
              <div key={field.key} className="addons-form-field">
                <label htmlFor={inputId} className="addons-form-label">
                  {field.label}
                </label>
                <select
                  id={inputId}
                  className="addons-form-input"
                  value={currentStr}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                >
                  {(field.options ?? []).map((opt) => (
                    <option key={opt} value={opt}>
                      {field.optionLabels && Object.hasOwn(field.optionLabels, opt)
                        ? field.optionLabels[opt]
                        : opt}
                    </option>
                  ))}
                </select>
                {field.description && <span className="addons-row-notice">{field.description}</span>}
              </div>
            );
          }

          if (field.type === 'number') {
            return (
              <div key={field.key} className="addons-form-field">
                <label htmlFor={inputId} className="addons-form-label">
                  {field.label}
                </label>
                <input
                  id={inputId}
                  type="number"
                  className="addons-form-input"
                  value={typeof currentVal === 'number' ? currentVal : 0}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    if (Number.isFinite(num)) {
                      handleFieldChange(field.key, num);
                    }
                  }}
                  onCompositionStart={() => {
                    isComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    isComposingRef.current = false;
                  }}
                  onKeyDown={handleInputKeyDown}
                />
                {field.description && <span className="addons-row-notice">{field.description}</span>}
              </div>
            );
          }

          return (
            <div key={field.key} className="addons-form-field">
              <label htmlFor={inputId} className="addons-form-label">
                {field.label}
              </label>
              <input
                id={inputId}
                type="text"
                className="addons-form-input"
                value={String(currentVal ?? '')}
                onChange={(e) => handleFieldChange(field.key, e.target.value)}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false;
                }}
                onKeyDown={handleInputKeyDown}
              />
              {field.description && <span className="addons-row-notice">{field.description}</span>}
            </div>
          );
        })
      )}

      {showCleanOnExitControl && (
        <div className="addons-form-field" data-testid="addon-clean-on-exit-field">
          <label htmlFor={`addon-clean-on-exit-${addonId}`} className="addons-form-label">
            {strings.addons_clean_on_exit_label}
          </label>
          <select
            id={`addon-clean-on-exit-${addonId}`}
            className="addons-form-input"
            data-testid="addon-clean-on-exit-select"
            value={cleanOnExit}
            onChange={(e) => {
              const val = e.target.value;
              if (val === 'inherit' || val === 'off' || val === 'on') {
                setCleanOnExit(val);
              }
            }}
          >
            <option value="inherit">
              {formatTemplate(strings.addons_clean_on_exit_inherit, {
                effective: resolveEffectiveCleanOnExit(
                  'inherit',
                  globalCleanOnExitMode,
                  manifestCleanOnExitDefault
                )
                  ? strings.addons_clean_on_exit_state_on
                  : strings.addons_clean_on_exit_state_off,
              })}
            </option>
            <option value="off">{strings.addons_clean_on_exit_off}</option>
            <option value="on">{strings.addons_clean_on_exit_on}</option>
          </select>
          <span className="addons-row-notice">{strings.addons_clean_on_exit_description}</span>
        </div>
      )}

      {validationError && (
        <p className="addons-form-error" role="alert" data-testid="addon-settings-validation-error">
          {validationError}
        </p>
      )}

      {(hasSchema || isRawJsonMode || showCleanOnExitControl) && (
        <div>
          <button
            type="submit"
            className="addons-btn is-primary"
            aria-disabled={isSaving || isGameRunning}
            onClick={(e) => {
              if (isSaving || isGameRunning) {
                e.preventDefault();
              }
            }}
          >
            {isSaving ? strings.addons_saving : strings.addons_settings_save}
          </button>
        </div>
      )}
    </form>
  );
}
