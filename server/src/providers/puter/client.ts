import { createRequire } from 'node:module';
import type { Puter } from '@heyputer/puter.js';

const require = createRequire(import.meta.url);
const { init } = require('@heyputer/puter.js/src/init.cjs') as {
  init(authToken: string): Puter;
};

export const DEFAULT_PUTER_MODEL = 'gpt-5.4-nano';
export class PuterError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function errorDetails(error: unknown): { status: number; message: string } {
  if (typeof error !== 'object' || error === null) {
    return { status: 502, message: 'Puter request failed.' };
  }
  const details = error as { status?: unknown; message?: unknown; msg?: unknown };
  const status = typeof details.status === 'number' ? details.status : 502;
  const message = typeof details.message === 'string' ? details.message
    : typeof details.msg === 'string' ? details.msg
      : 'Puter request failed.';
  return { status, message };
}

export async function verifyPuterToken(token: string): Promise<string> {
  try {
    const user = await init(token).auth.getUser();
    if (!user.username) throw new Error('Puter did not return a username.');
    return user.username;
  } catch (error) {
    const details = errorDetails(error);
    throw new PuterError(details.status, details.message);
  }
}

export async function puterChat(
  token: string,
  messages: { role: string; content: string }[],
  model: string,
  maxTokens: number,
): Promise<string> {
  try {
    const result = await init(token).ai.chat(messages, { model, max_tokens: maxTokens, normalize: true });
    const content = result.message?.content;
    if (typeof content !== 'string') throw new Error('Puter returned a non-text response.');
    return content;
  } catch (error) {
    const details = errorDetails(error);
    throw new PuterError(details.status, details.message);
  }
}
