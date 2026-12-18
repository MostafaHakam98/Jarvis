import type { AgentId } from '../../../vscode/src/agents/types.js';

/** Durable proof agreed before a section runs. Item claims never change these assertions or their verdicts. */
export interface ValidationContract {
  version: 1; source: string; assertions: { id: string; text: string }[];
  approvedAt?: number; waived?: { id: string; at: number }[]; rounds: number;
  validation?: { at: number; agent: AgentId; stamp: string; results: AssertionResult[]; problem?: string };
}
export interface AssertionResult { id: string; status: 'met' | 'unmet'; evidence: string }
export const MAX_ASSERTIONS = 40;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Bounded JSON-only protocol, including fenced output for providers without constrained output. Never infer a pass. */
function read(reply: string): Record<string, unknown> {
  if (reply.length > 60_000) throw new Error('Validation reply exceeded 60000 characters.');
  const fence = /```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/.exec(reply);
  let value: unknown;
  if (fence) value = JSON.parse(fence[1]!);
  else {
    const text = reply.trimEnd();
    // Claude can emit commentary before its schema-constrained final object. Read only the trailing object.
    for (let at = text.lastIndexOf('{'), tries = 0; at >= 0 && tries < 200; at = at > 0 ? text.lastIndexOf('{', at - 1) : -1, tries++) {
      try { value = JSON.parse(text.slice(at)); break; } catch { /* an inner brace */ }
    }
  }
  if (!object(value) || value.version !== 1) throw new Error('Expected a version 1 validation result.');
  return value;
}
export function readContract(reply: string): ValidationContract['assertions'] {
  const value = read(reply);
  if (!Array.isArray(value.assertions) || !value.assertions.length || value.assertions.length > MAX_ASSERTIONS)
    throw new Error(`The contract needs 1 to ${MAX_ASSERTIONS} assertions.`);
  const texts = value.assertions.map(item => {
    if (!object(item) || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 600)
      throw new Error('Each assertion needs testable text of at most 600 characters.');
    return item.text.trim();
  });
  if (new Set(texts).size !== texts.length) throw new Error('The contract repeated an assertion.');
  return texts.map((text, index) => ({ id: `A${index + 1}`, text }));
}
export function readValidation(reply: string, contract: ValidationContract): AssertionResult[] {
  const value = read(reply);
  if (!Array.isArray(value.results) || value.results.length !== contract.assertions.length)
    throw new Error('The validator must report every approved assertion exactly once.');
  const seen = new Set<string>();
  return value.results.map(item => {
    if (!object(item) || typeof item.id !== 'string' || seen.has(item.id) || !contract.assertions.some(assertion => assertion.id === item.id)
      || !['met', 'unmet'].includes(String(item.status)) || typeof item.evidence !== 'string' || !item.evidence.trim() || item.evidence.length > 1200)
      throw new Error('Invalid assertion ID, status or evidence in the validator result.');
    seen.add(item.id);
    return { id: item.id, status: item.status as AssertionResult['status'], evidence: item.evidence.trim() };
  });
}
export const CONTRACT_SCHEMA: Record<string, unknown> = {
  type: 'object', additionalProperties: false, required: ['version', 'assertions'], properties: {
    version: { type: 'integer', enum: [1] }, assertions: { type: 'array', minItems: 1, maxItems: MAX_ASSERTIONS,
      items: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } } },
  },
};
export const VALIDATION_SCHEMA: Record<string, unknown> = {
  type: 'object', additionalProperties: false, required: ['version', 'results'], properties: {
    version: { type: 'integer', enum: [1] }, results: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['id', 'status', 'evidence'], properties: {
        id: { type: 'string' }, status: { type: 'string', enum: ['met', 'unmet'] }, evidence: { type: 'string' },
      },
    } },
  },
};
export function validationLines(contract: ValidationContract | undefined): string[] {
  if (!contract) return [];
  return [`Validation contract: ${contract.approvedAt === undefined ? 'awaiting approval' : 'approved'}; fix rounds ${contract.rounds}.`,
    ...(contract.validation ? [`Last validation: ${contract.validation.agent}, ${new Date(contract.validation.at).toISOString()}. Rechecked after subsequent work.`] : []),
    ...contract.assertions.map(assertion => {
      const result = contract.validation?.results.find(result => result.id === assertion.id);
      const waived = contract.waived?.some(entry => entry.id === assertion.id);
      return `${assertion.id} [${waived ? 'skipped by owner' : result?.status ?? 'unchecked'}] ${assertion.text}${result ? `: ${result.evidence}` : ''}`;
    }), ...(contract.validation?.problem ? [`Validation unavailable: ${contract.validation.problem}`] : [])];
}
