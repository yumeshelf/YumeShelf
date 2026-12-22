import type {
  AddonCapabilities,
  AddonCleanOnExitGlobalMode,
  AddonFieldVisibilityRule,
  AddonManifest,
  AddonVariantAsset,
  GameAddonCleanOnExitOverride,
  PinnedMenuEntry,
} from './types.js';

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeRecordKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && !FORBIDDEN_RECORD_KEYS.has(key);
}

export type AddonVisibilityField = {
  readonly key: string;
  readonly visibleWhen?: AddonFieldVisibilityRule;
};

/**
 * Evaluate declarative conditional visibility (`visibleWhen`) transitively.
 * Browser-safe (zero runtime imports). Guards against prototype keys, self-references,
 * and dependency cycles, unwinding `visiting` in a `finally` block so diamond DAGs
 * resolve cleanly without false cycle hits.
 */
export function isAddonFieldVisible(
  field: AddonVisibilityField,
  values: Readonly<Record<string, unknown>>,
  fieldsByKey?: ReadonlyMap<string, AddonVisibilityField>,
  visiting?: Set<string>,
  memo?: Map<string, boolean>
): boolean {
  if (!isSafeRecordKey(field.key)) {
    return false;
  }
  const rule = field.visibleWhen;
  if (!rule) {
    return true;
  }
  if (!isSafeRecordKey(rule.field) || rule.field === field.key) {
    return false;
  }

  const activeMemo = memo ?? new Map<string, boolean>();
  if (activeMemo.has(field.key)) {
    return activeMemo.get(field.key) === true;
  }

  const activeVisiting = visiting ?? new Set<string>();
  if (activeVisiting.has(field.key)) {
    return false;
  }

  activeVisiting.add(field.key);
  let visible = false;
  let hitCycle = false;
  try {
    if (fieldsByKey && fieldsByKey.has(rule.field)) {
      if (activeVisiting.has(rule.field)) {
        hitCycle = true;
        return false;
      }
      const controller = fieldsByKey.get(rule.field)!;
      if (!isAddonFieldVisible(controller, values, fieldsByKey, activeVisiting, activeMemo)) {
        visible = false;
        activeMemo.set(field.key, false);
        return false;
      }
    }

    if (!Object.hasOwn(values, rule.field)) {
      visible = false;
      activeMemo.set(field.key, false);
      return false;
    }

    const currentValue = values[rule.field];
    if (Object.hasOwn(rule, 'equals') && rule.equals !== undefined) {
      visible = currentValue === rule.equals;
    } else if (Array.isArray(rule.oneOf)) {
      visible = rule.oneOf.some((candidate) => currentValue === candidate);
    } else {
      visible = false;
    }
    activeMemo.set(field.key, visible);
    return visible;
  } finally {
    activeVisiting.delete(field.key);
    if (hitCycle) {
      activeMemo.delete(field.key);
    }
  }
}

/**
 * Resolve effective clean-on-exit behavior using 3-tier precedence:
 * 1. Per-game/add-on override (`true` / `false`; `'inherit'` or `undefined` falls through)
 * 2. Global mode (`'always'` -> `true`, `'never'` -> `false`; `'default'` or `undefined` falls through)
 * 3. Manifest `cleanOnExitDefault` (`true` -> `true`, else `false`)
 */
export function resolveEffectiveCleanOnExit(
  perGameOverride: GameAddonCleanOnExitOverride | undefined,
  globalMode: AddonCleanOnExitGlobalMode | undefined,
  manifestDefault: boolean | undefined
): boolean {
  if (perGameOverride === true) {
    return true;
  }
  if (perGameOverride === false) {
    return false;
  }
  if (globalMode === 'always') {
    return true;
  }
  if (globalMode === 'never') {
    return false;
  }
  return manifestDefault === true;
}

/**
 * Return whether a manifest/variant pair represents an auto-spawnable background companion.
 * Actions-only add-ons with an `entryPoint` or `externalExecutable` and no `companionArgs`
 * are never treated as background companions, while legacy v1 companion/composite manifests
 * without `actions` and strategy-free hybrids declaring `actions` + `companionArgs` remain eligible.
 */
export function isCompanionVariantEligible(
  manifest: AddonManifest,
  variant: AddonVariantAsset | undefined
): boolean {
  const hasActions = Boolean(manifest.actions && manifest.actions.length > 0);
  const hasExecutable = manifest.externalExecutable !== undefined || Boolean(variant?.entryPoint);
  return Boolean(hasExecutable && (!hasActions || variant?.companionArgs !== undefined));
}

/**
 * Derive runtime and UI capabilities purely from declared manifest fields (zero `strategy` branching).
 */
export function resolveAddonCapabilities(manifest: AddonManifest): AddonCapabilities {
  const hasActions = Boolean(manifest.actions && manifest.actions.length > 0);
  const hasItems = Boolean(manifest.itemsSchema && manifest.itemsSchema.length > 0);
  const hasCompanion =
    manifest.variants && manifest.variants.length > 0
      ? manifest.variants.some((v) => isCompanionVariantEligible(manifest, v))
      : isCompanionVariantEligible(manifest, undefined);
  const hasFileDeployment = Boolean(
    manifest.directorySwap ||
      manifest.variants?.some(
        (v) => (v.shimFiles?.length ?? 0) > 0 || (v.shimTemplates?.length ?? 0) > 0
      )
  );
  const hasLaunchBehavior = Boolean(
    manifest.launchArgs?.length ||
      (manifest.launchEnv !== undefined && Object.keys(manifest.launchEnv).length > 0) ||
      hasCompanion ||
      hasFileDeployment
  );

  return {
    hasLaunchBehavior,
    hasCompanion,
    hasActions,
    hasItems,
    hasFileDeployment,
  };
}

/**
 * Derive pinned quick-menu entries purely from capabilities and `pinnedActions`.
 * Enforces the anti-ghost-pin invariant: if `!hasLaunchBehavior` and `pinnedActions`
 * is omitted or empty, returns `[{ kind: 'open-actions-tab' }]`.
 */
export function resolvePinnedMenuEntries(manifest: AddonManifest): readonly PinnedMenuEntry[] {
  const { hasLaunchBehavior } = resolveAddonCapabilities(manifest);
  const entries: PinnedMenuEntry[] = [];

  if (hasLaunchBehavior) {
    entries.push({ kind: 'toggle' });
  }

  const actionsById = new Map((manifest.actions ?? []).map((action) => [action.id, action]));
  for (const token of manifest.pinnedActions ?? []) {
    if (token === 'actions_tab') {
      entries.push({ kind: 'open-actions-tab' });
      continue;
    }
    const action = actionsById.get(token);
    if (action) {
      entries.push({ kind: 'action', action });
    }
  }

  if (entries.length === 0) {
    entries.push({ kind: 'open-actions-tab' });
  }

  return entries;
}
