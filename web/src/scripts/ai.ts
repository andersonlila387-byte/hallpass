// The lecturer's AI account lives on the server: keys are stored encrypted there and every call to the provider is made by the server.
// This file only talks to the HallPass server. No key is kept in the browser.
import { api } from './api';

export type ProviderId = 'claude' | 'gemini' | 'openai' | 'openrouter';

export interface Provider {
  id: ProviderId;
  name: string;
  keyHint: string;
  keyUrl: string;
  billingUrl: string;
}

export const providers: Provider[] = [
  { id: 'claude', name: 'Claude', keyHint: 'sk-ant-…', keyUrl: 'https://platform.claude.com/settings/keys', billingUrl: 'https://platform.claude.com/settings/billing' },
  { id: 'gemini', name: 'Gemini', keyHint: 'AIza…', keyUrl: 'https://aistudio.google.com/apikey', billingUrl: 'https://aistudio.google.com/usage' },
  { id: 'openai', name: 'ChatGPT (OpenAI)', keyHint: 'sk-…', keyUrl: 'https://platform.openai.com/api-keys', billingUrl: 'https://platform.openai.com/settings/organization/billing/overview' },
  { id: 'openrouter', name: 'OpenRouter', keyHint: 'sk-or-…', keyUrl: 'https://openrouter.ai/settings/keys', billingUrl: 'https://openrouter.ai/settings/credits' },
];
export const providerOf = (id: string) => providers.find((p) => p.id === id) ?? providers[0];

export interface Account {
  active: ProviderId;
  fallback: ProviderId | '';
  limit: number;
  providers: { id: ProviderId; hasKey: boolean; last4: string; model: string; defaultModel: string }[];
  ready: boolean;
  available: boolean;
  usage?: { month: string; rows: { provider: ProviderId; calls: number; input: number; output: number }[]; calls: number; tokens: number };
}

export const getAccount = () => api<Account>('GET', '/v1/ai/account');
export const saveAccount = (a: { active: ProviderId; fallback: ProviderId | ''; limit: number; models?: Record<string, string> }) => api<Account>('PUT', '/v1/ai/account', a);
export const saveKey = (p: ProviderId, key: string) => api<Account>('PUT', `/v1/ai/keys/${p}`, { key });
export const removeKey = (p: ProviderId) => api<Account>('DELETE', `/v1/ai/keys/${p}`);

export interface Suggestion { attemptId: string; mark: number; reason: string; provider: ProviderId; flagged: boolean; flagReason: string; status: 'suggested' | 'accepted' }
export interface Suggestions { items: Suggestion[]; waiting: number; stopped: number; problems: string[] }

export const queueSuggestions = (examId: string, questionId: string, attemptIds?: string[]) =>
  api<{ queued: number }>('POST', `/v1/exams/${examId}/ai/suggest`, { questionId, attemptIds });
export const readSuggestions = (examId: string, questionId: string) =>
  api<Suggestions>('GET', `/v1/exams/${examId}/ai/suggestions?questionId=${questionId}`);

/** Waits for the server's queue to finish this question's answers. */
export async function waitForSuggestions(examId: string, questionId: string, tick?: (s: Suggestions) => void, maxMs = 180000): Promise<Suggestions> {
  const end = Date.now() + maxMs;
  for (;;) {
    const s = await readSuggestions(examId, questionId);
    tick?.(s);
    if (!s.waiting || Date.now() > end) return s;
    await new Promise((r) => setTimeout(r, 1500));
  }
}
