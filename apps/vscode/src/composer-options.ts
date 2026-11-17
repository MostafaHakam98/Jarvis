import { ActionFailure } from '@jarvis/audio/errors';
import type { AgentCatalog, Effort, ModelChoice, SkillChoice } from './agents/types.js';

export const emptyCatalog = (): AgentCatalog => ({ skills: [], models: [], providers: [] });

/** Keep saved aliases selectable even when the CLI catalog changes or is unavailable. */
export function modelChoices(catalog: AgentCatalog, saved: string, provider = '', defaultLabel = 'CLI default') {
  const reported = provider && provider !== catalog.defaultProvider ? [] : catalog.models;
  return [{ id: '', label: defaultLabel }, ...reported,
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

export function modelEfforts(catalog: AgentCatalog, model: string): Effort[] {
  return catalog.models.find(item => item.id === (model || catalog.defaultModel) || item.aliases?.includes(model || catalog.defaultModel || ''))?.efforts ?? [];
}

export function checkOptions(catalog: AgentCatalog, provider: string, model: string, effort: string) {
  if (provider && !catalog.providers.some(item => item.id === provider)) throw new ActionFailure('Choose a provider reported by the installed CLI. Configure additional providers in the CLI first.');
  // Custom gateways can expose their own aliases; those may be typed, but never receive guessed effort options.
  if (effort && provider && provider !== catalog.defaultProvider) throw new ActionFailure('Use Default effort with a different provider; this CLI catalog describes its startup provider.');
  if (effort && !modelEfforts(catalog, model).includes(effort as Effort)) throw new ActionFailure('This model does not report support for that effort level. Choose Default effort.');
}

export function claudeModels(models: { value: string; displayName: string; resolvedModel?: string; supportedEffortLevels?: Effort[] }[]): ModelChoice[] {
  return models.map(model => ({ id: model.value, label: model.displayName, efforts: model.supportedEffortLevels ?? [], ...(model.resolvedModel ? { aliases: [model.resolvedModel] } : {}) }));
}
