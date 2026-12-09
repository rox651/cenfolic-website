import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export class ElevenLabsQuotaError extends Error {
  constructor() { super('ElevenLabs informó que no quedan créditos suficientes.'); }
}

/** @param {{elevenlabs: (text: string) => Promise<Buffer>, openai: (text: string) => Promise<Buffer>}} providers */
export function selectTts(providers, preferred = 'elevenlabs') {
  if (preferred === 'openai') return providers.openai;
  if (preferred !== 'elevenlabs') throw new Error('DEVOTIONAL_TTS_PROVIDER debe ser elevenlabs u openai.');
  return async (text) => {
    try { return await providers.elevenlabs(text); }
    catch (error) {
      if (!(error instanceof ElevenLabsQuotaError)) throw error;
      return providers.openai(text);
    }
  };
}

export function runOpenAI({ script, input, output, instructionsPath, apiKey }) {
  return new Promise((done, reject) => {
    const child = spawn(process.env.DEVOTIONAL_OPENAI_PYTHON || 'python3',
      ['-B', script, '--input', input, '--output', output, '--instructions', instructionsPath], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8',
          HTTPS_PROXY: process.env.HTTPS_PROXY, NO_PROXY: process.env.NO_PROXY,
          SSL_CERT_FILE: process.env.SSL_CERT_FILE, OPEN_AI_KEY: apiKey },
        stdio: 'ignore',
        timeout: 165_000,
      });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (signal) reject(new Error('La síntesis OpenAI terminó con señal ' + signal + '.'));
      else done(code);
    });
  });
}

export async function synthesizeOpenAI(text, run = runOpenAI, apiKey = process.env.OPEN_AI_KEY, instructions = '') {
  if (!apiKey?.trim()) throw new Error('OPEN_AI_KEY no está configurada.');
  const directory = await mkdtemp(join(tmpdir(), 'cenfolic-openai-'));
  const script = resolve('scripts', 'generate-devocional-openai.py');
  const input = join(directory, 'input.txt');
  const output = join(directory, 'audio.mp3');
  const instructionsPath = join(directory, 'instructions.txt');
  try {
    await writeFile(input, text, { encoding: 'utf8', mode: 0o600 });
    await writeFile(instructionsPath, instructions, { encoding: 'utf8', mode: 0o600 });
    const code = await run({ script, input, output, instructionsPath, apiKey });
    if (code === 4) throw new Error('La transcripción de OpenAI no coincide con el guion.');
    if (code === 5) throw new Error('OpenAI Realtime rechazó la conexión; revisa acceso y permisos.');
    if (code !== 0) throw new Error('La síntesis OpenAI terminó con código ' + code + '.');
    const audio = await readFile(output);
    if (!audio.length) throw new Error('OpenAI devolvió audio vacío.');
    return audio;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function runElevenLabs({ script, input, output, apiKey }) {
  if (!apiKey) throw new Error('ELEVENLABS_API_KEY no está configurada.');
  return new Promise((done, reject) => {
    // Only a structured quota failure from the script has exit code 3.
    // Never include the credential or the provider error body in CI output.
    const child = spawn('python3', ['-B', script, '--input', input, '--output', output], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8',
        HTTPS_PROXY: process.env.HTTPS_PROXY, NO_PROXY: process.env.NO_PROXY,
        SSL_CERT_FILE: process.env.SSL_CERT_FILE, ELEVENLABS_API_KEY: apiKey },
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (signal) reject(new Error('El proceso de ElevenLabs terminó con la señal ' + signal + '.'));
      else done(code);
    });
  });
}

/** @param {string} text */
export async function synthesizeElevenLabs(text, run = runElevenLabs, apiKey = process.env.ELEVENLABS_API_KEY) {
  const directory = await mkdtemp(join(tmpdir(), 'cenfolic-tts-'));
  const script = resolve('scripts', 'generate-devocional-elevenlabs.py');
  const input = join(directory, 'input.txt');
  const output = join(directory, 'audio.mp3');
  try {
    await writeFile(input, text, { encoding: 'utf8', mode: 0o600 });
    const code = await run({ script, input, output, apiKey });
    if (code === 3) throw new ElevenLabsQuotaError();
    if (code !== 0) throw new Error('El script de ElevenLabs terminó con código ' + code + '.');
    const audio = await readFile(output);
    if (!audio.length) throw new Error('El script de ElevenLabs devolvió audio vacío.');
    return audio;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
