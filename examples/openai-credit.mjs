// Text-only Responses API example. Supply conservative rate ceilings and a provider cap.
import fs from 'node:fs';

const [, , model, limit, inputRate, outputRate] = process.argv;
const input = fs.readFileSync(0, 'utf8');
if (!process.env.OPENAI_API_KEY || !model || ![limit, inputRate, outputRate].every(v =>
  Number.isFinite(+v) && +v > 0)) process.exit(2);

// Allow one token per UTF-8 byte plus framing overhead. Refuse before sending if too large.
const available = limit * 1e6 - (Buffer.byteLength(input) + 512) * inputRate;
const maxOutput = Math.min(4096, Math.floor(available / outputRate));
if (maxOutput < 16) process.exit(2);
const response = await fetch('https://api.openai.com/v1/responses', {
  method: 'POST', redirect: 'error',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
  body: JSON.stringify({ model, input, max_output_tokens: maxOutput, store: false })
});
if (!response.ok) process.exit(3);
const data = await response.json();
const result = data.output?.flatMap(item => item.content ?? [])
  .filter(part => part.type === 'output_text').map(part => part.text).join('\n');
const { input_tokens, output_tokens } = data.usage ?? {};
const cost = [input_tokens, output_tokens].every(n => Number.isSafeInteger(n) && n >= 0)
  ? (input_tokens * inputRate + output_tokens * outputRate) / 1e6 : undefined;
console.log(JSON.stringify({ result, total_cost_usd: cost, is_error: !result || data.status !== 'completed' }));
