import { GoogleGenerativeAI } from '@google/generative-ai';
import { executeWithResilience } from './resilience';

const FLASH_MODEL = 'gemini-3.5-flash-lite';

function model(name: string) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('Missing required environment variable: GEMINI_API_KEY');
  return new GoogleGenerativeAI(key).getGenerativeModel({ model: name });
}

export async function generateGeminiText(prompt: string) {
  const result = await executeWithResilience('gemini', () => model(FLASH_MODEL).generateContent(prompt));
  return result.response.text();
}

export async function streamGeminiText(prompt: string, onChunk: (chunk: string) => void | Promise<void>) {
  const result = await executeWithResilience('gemini', () => model(FLASH_MODEL).generateContentStream(prompt));
  let output = '';
  for await (const item of result.stream) {
    const chunk = item.text();
    if (chunk) { output += chunk; await onChunk(chunk); }
  }
  return output;
}
