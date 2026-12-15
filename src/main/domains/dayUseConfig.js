// @ts-check

/** @typedef {Record<string, unknown>} DayUseConfigRecord */
/** @typedef {{templates?: unknown, day_use_templates?: unknown, resources?: unknown, day_use_resources?: unknown, updated_at?: unknown, expected_updated_at?: unknown, lodge_id?: unknown}} DayUseConfigInput */
/** @typedef {{includeMeta?: unknown}} DayUseConfigOptions */

import { state } from '../state.js';
import { readCache, writeCache } from './infrastructure.js';
import {
  DEFAULT_DAY_USE_RESOURCES,
  DEFAULT_DAY_USE_TEMPLATES,
  normalizeDayUseResource,
  normalizeDayUseTemplate,
  resolveDayUseResources,
  resolveDayUseTemplates
} from '../../shared/dayUseConfig.js';

const CACHE_KEY = 'day_use_config';

/** @param {unknown} config @returns {DayUseConfigRecord} */
function normalizeConfig(config = {}) {
  // This is a type-only view of existing property reads; malformed cache
  // values retain their original property-access behavior.
  const value = /** @type {DayUseConfigInput} */ (config);
  const templateRows = Array.isArray(value.templates)
    ? value.templates
    : Array.isArray(value.day_use_templates)
      ? value.day_use_templates
      : DEFAULT_DAY_USE_TEMPLATES;
  const resourceRows = Array.isArray(value.resources)
    ? value.resources
    : Array.isArray(value.day_use_resources)
      ? value.day_use_resources
      : DEFAULT_DAY_USE_RESOURCES;
  return {
    lodge_id: state.lodgeId || value.lodge_id || null,
    templates: resolveDayUseTemplates({ day_use_templates: templateRows }),
    resources: resolveDayUseResources({ day_use_resources: resourceRows }),
    updated_at: value.updated_at || null
  };
}

/** @returns {DayUseConfigRecord} */
function readLocalDayUseConfig() {
  const cached = /** @type {unknown} */ (readCache(CACHE_KEY));
  // JSON cache contents are not validated here; this assertion only permits
  // the original numeric property read and does not establish an array shape.
  const cachedFirst = /** @type {unknown[]} */ (cached)[0];
  if (cachedFirst) return normalizeConfig(cachedFirst);

  const legacySettingsValue = /** @type {unknown[]} */ (readCache('settings'))?.[0] || {};
  const legacySettings = /** @type {DayUseConfigInput} */ (legacySettingsValue);
  return normalizeConfig({
    lodge_id: state.lodgeId,
    templates: legacySettings.day_use_templates,
    resources: legacySettings.day_use_resources
  });
}

/** @returns {Promise<DayUseConfigRecord | null>} */
async function getRemoteDayUseConfig() {
  const result = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
    .from('day_use_config')
    .select('*')
    .eq('lodge_id', state.lodgeId)
    .maybeSingle();

  if (!result.error) return result.data ? normalizeConfig(result.data) : null;

  const message = /** @type {string} */ (/** @type {{message?: unknown}} */ (result.error).message || '');
  if (/relation .*day_use_config|could not find .*day_use_config|schema cache/i.test(message)) {
    return null;
  }
  throw new Error(/** @type {string} */ (message));
}

/** @param {{templateKey?: unknown, templateName?: unknown}} [options] @returns {unknown} */
export function getCachedDayUseTemplate(options = {}) {
  const cached = readLocalDayUseConfig()
  const templates = Array.isArray(cached?.templates) ? cached.templates : []
  const key = String(options?.templateKey || '').trim().toLowerCase()
  const name = String(options?.templateName || '').trim().toLowerCase()
  for (const t of templates) {
    if (key && String(t?.key || '').trim().toLowerCase() === key) return t
  }
  for (const t of templates) {
    if (name && String(t?.name || '').trim().toLowerCase() === name) return t
  }
  return null
}

/** @returns {Promise<DayUseConfigRecord>} */
export async function getDayUseConfig() {
  if (!state.lodgeId) return normalizeConfig();

  if (state.isOnline) {
    try {
      const remote = await getRemoteDayUseConfig();
      if (remote) {
        writeCache(CACHE_KEY, [remote]);
        return remote;
      }
    } catch (error) {
      console.error('[DAY_USE_CONFIG] load failed:', /** @type {{message?: unknown}} */ (error).message);
    }
  }

  const local = readLocalDayUseConfig();
  writeCache(CACHE_KEY, [local]);
  return local;
}

/** @param {unknown} data @param {DayUseConfigOptions} [options] @returns {Promise<unknown>} */
export async function saveDayUseConfig(data = {}, options = {}) {
  const value = /** @type {DayUseConfigInput} */ (data);
  if (!state.lodgeId) throw new Error('Choose a lodge profile on this computer before saving Day Use setup.');

  if (!state.isOnline) {
    throw new Error('Activity setup needs an internet connection. Nothing was saved — your changes are still on this screen.');
  }

  const config = normalizeConfig({
    lodge_id: state.lodgeId,
    templates: /** @type {unknown[]} */ (value.templates || value.day_use_templates || []).map((template) => normalizeDayUseTemplate(template)),
    resources: /** @type {unknown[]} */ (value.resources || value.day_use_resources || []).map((resource) => normalizeDayUseResource(resource)),
    updated_at: new Date().toISOString()
  });

  if (!Object.prototype.hasOwnProperty.call(value, 'expected_updated_at')) {
    throw new Error('Reload Activity Setup before saving so the server can verify its current revision. Your changes are still on this screen.');
  }
  const result = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
    .rpc('save_day_use_config', { payload: {
      lodge_id: state.lodgeId,
      templates: config.templates,
      resources: config.resources,
      expected_updated_at: value.expected_updated_at ?? null
    } });

  if (result.error) {
    const message = /** @type {string} */ (/** @type {{message?: unknown}} */ (result.error).message || '');
    if (/relation .*day_use_config|could not find .*day_use_config|schema cache/i.test(message)) {
      throw new Error('Activity setup needs the server. Nothing was saved — your changes are still on this screen.');
    }
    throw new Error(/** @type {string} */ (message));
  }

  if (!result.data?.success) throw new Error(result.data?.error || 'Day Use setup was not saved. Reload Activity Setup; your changes are still on this screen.');
  const saved = normalizeConfig(result.data.data || config);
  writeCache(CACHE_KEY, [saved]);
  return options?.includeMeta === true
    ? { data: saved, meta: { persistence: 'remote', online: true, pending: false } }
    : saved;
}
