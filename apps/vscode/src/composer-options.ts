import { ActionFailure } from '@jarvis/audio/errors';
import type { AgentCatalog, Effort, ModelChoice, SkillChoice } from './agents/types.js';

export const emptyCatalog = (): AgentCatalog => ({ skills: [], models: [], providers: [] });

/** Keep saved aliases selectable even when the CLI catalog changes or is unavailable. */
export function modelChoices(catalog: AgentCatalog, saved: string, provider = '', defaultLabel?: string) {
  const reported = provider && provider !== catalog.defaultProvider ? [] : catalog.models;
  const label = !defaultLabel || defaultLabel === 'CLI default' ? cliDefaultLabel(catalog, provider) : defaultLabel;
  return [{ id: '', label }, ...reported,
    ...(saved && !reported.some(item => item.id === saved) ? [{ id: saved, label: `${saved} (saved model)` }] : [])];
}

/** Resolve only skills reported by the selected CLI; never accept paths from the webview. */
export function selectedSkills(text: string, skills: SkillChoice[], id?: string): SkillChoice[] {
  const token = /^\/([^\s]+)(?:\s|$)/.exec(text.trimStart())?.[1];
  if (!token) return [];
  const skill = id ? skills.find(item => item.id === id && item.name === token) : skills.find(item => item.name === token);
  if (id && !skill) throw new ActionFailure('That skill is no longer available. Refresh Skills and select it again.');
  return skill ? [skill] : [];
}

/** Efforts from least to most thinking, the order every effort control shows them in. */
export const EFFORT_ORDER: Effort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const EFFORT_NAMES: Record<Effort, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' };
export const effortLabel = (effort: Effort | '' | undefined) => effort ? EFFORT_NAMES[effort] ?? effort : 'Default';
export const sortEfforts = (efforts: Iterable<Effort>): Effort[] => [...new Set(efforts)].sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));

const CONTEXT_SUFFIX = /(\[[^\]]+\])$/;

function matchModel(catalog: AgentCatalog, id: string, skipDefaultAlias = false): ModelChoice | undefined {
  if (!id) return undefined;
  const pool = skipDefaultAlias ? catalog.models.filter(item => item.id !== 'default') : catalog.models;
  return pool.find(item => item.id === id)
    ?? pool.find(item => item.id !== 'default' && item.aliases?.includes(id))
    ?? pool.find(item => item.aliases?.includes(id));
}

/** The catalog entry a saved model id names: its own id, or one of its aliases (including per-effort variant ids). */
export function findModel(catalog: AgentCatalog, model: string) {
  const exact = matchModel(catalog, model);
  if (exact) return exact;
  const base = model.replace(CONTEXT_SUFFIX, '');
  return base !== model ? matchModel(catalog, base) : undefined;
}

/**
 * The concrete model name that the CLI's default resolves to (for example "Opus 5.5", "GPT-6.1-Sol" or "Gemini 4 Neon"),
 * or undefined when the CLI does not expose its default or another provider is selected.
 */
export function defaultModelLabel(catalog: AgentCatalog, provider = ''): string | undefined {
  if (provider && provider !== catalog.defaultProvider) return undefined;
  const raw = catalog.defaultModel?.trim();
  if (!raw) return undefined;
  if (raw.toLowerCase() === 'default') {
    const entry = catalog.models.find(item => item.id === 'default');
    const resolved = entry?.aliases?.find(alias => alias && alias.toLowerCase() !== 'default');
    if (!resolved) return undefined;
    return matchModel(catalog, resolved, true)?.label ?? resolved;
  }
  const suffix = CONTEXT_SUFFIX.exec(raw)?.[1] ?? '';
  const base = suffix ? raw.slice(0, -suffix.length) : raw;
  const found = matchModel(catalog, base, true);
  if (found) return suffix ? `${found.label} ${suffix}` : found.label;
  return raw;
}

/** Label for the CLI default choice, showing the concrete resolved model beside it when known. */
export function cliDefaultLabel(catalog: AgentCatalog, provider = '', baseLabel = 'CLI default'): string {
  const resolved = defaultModelLabel(catalog, provider);
  return resolved ? `${baseLabel} (${resolved})` : baseLabel;
}
/**
 * A saved model and effort as one catalog model plus an effort. Settings saved before Jarvis grouped Antigravity's
 * models name a variant ("gemini-4-neon-low"): that becomes the model "gemini-4-neon" at effort "low".
 */
export function canonicalModel(catalog: AgentCatalog, model: string, effort: Effort | '' = ''): { model: string; effort: Effort | '' } {
  const found = model ? findModel(catalog, model) : undefined;
  if (!found || found.id === model) return { model, effort };
  const variant = Object.entries(found.variants ?? {}).find(([, id]) => id === model)?.[0] as Effort | undefined;
  return { model: found.id, effort: effort || variant || '' };
}

export function modelEfforts(catalog: AgentCatalog, model: string): Effort[] {
  return findModel(catalog, model || catalog.defaultModel || '')?.efforts ?? [];
}

export function checkOptions(catalog: AgentCatalog, provider: string, model: string, effort: string) {
  if (provider && !catalog.providers.some(item => item.id === provider)) throw new ActionFailure('Choose a provider reported by the installed CLI. Configure additional providers in the CLI first.');
  // Custom gateways can expose their own aliases; those may be typed, but never receive guessed effort options.
  if (effort && provider && provider !== catalog.defaultProvider) throw new ActionFailure('Use Default effort with a different provider; this CLI catalog describes its startup provider.');
  if (effort && !modelEfforts(catalog, model).includes(effort as Effort)) throw new ActionFailure('This model does not report support for that effort level. Choose Default effort.');
}

export function claudeModels(models: { value: string; displayName: string; resolvedModel?: string; supportedEffortLevels?: Effort[] }[]): ModelChoice[] {
  // Short names ("opus", "default") follow the newest release; full ids pin a version.
  return models.map(model => ({ id: model.value, label: model.displayName, efforts: sortEfforts(model.supportedEffortLevels ?? []), group: /^[a-z]+$/.test(model.value) ? 'Latest' : 'Pinned versions',
    ...(model.resolvedModel ? { aliases: [model.resolvedModel] } : {}) }));
}
