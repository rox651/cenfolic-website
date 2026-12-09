import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTts, ElevenLabsQuotaError, synthesizeOpenAI, synthesizeElevenLabs } from '../src/helpers/tts-providers.mjs';
import { readFile, writeFile } from 'node:fs/promises';

function setup(error, fallbackError) {
  const calls = [];
  return { calls, providers: {
    elevenlabs: async (text) => {
      calls.push(['elevenlabs', text]);
      if (error) throw error;
      return Buffer.from('eleven');
    },
    openai: async (text) => {
      calls.push(['openai', text]);
      if (fallbackError) throw fallbackError;
      return Buffer.from('openai');
    },
  } };
}

test('ElevenLabs is the default and OpenAI is not called on success', async () => {
  const { calls, providers } = setup();
  assert.equal(String(await selectTts(providers)('Texto')), 'eleven');
  assert.deepEqual(calls, [['elevenlabs', 'Texto']]);
});

test('falls back to OpenAI once on confirmed insufficient credits', async () => {
  const { calls, providers } = setup(new ElevenLabsQuotaError());
  assert.equal(String(await selectTts(providers)('Texto')), 'openai');
  assert.deepEqual(calls, [['elevenlabs', 'Texto'], ['openai', 'Texto']]);
});

test('auth, rate limits and network errors do not trigger fallback', async () => {
  for (const message of ['HTTP 401', 'HTTP 429', 'timeout']) {
    const error = new Error(message);
    const { calls, providers } = setup(error);
    await assert.rejects(selectTts(providers)('Texto'), (actual) => actual === error);
    assert.deepEqual(calls, [['elevenlabs', 'Texto']]);
  }
});

test('OpenAI can be explicitly selected, and invalid configuration fails closed', async () => {
  const { calls, providers } = setup();
  assert.equal(String(await selectTts(providers, 'openai')('Texto')), 'openai');
  assert.deepEqual(calls, [['openai', 'Texto']]);
  assert.throws(() => selectTts(providers, 'typo'), /TTS_PROVIDER/);
});

test('an OpenAI fallback error is surfaced without a retry', async () => {
  const error = new Error('OpenAI error');
  const { calls, providers } = setup(new ElevenLabsQuotaError(), error);
  await assert.rejects(selectTts(providers)('Texto'), (actual) => actual === error);
  assert.deepEqual(calls, [['elevenlabs', 'Texto'], ['openai', 'Texto']]);
});

test('OpenAI adapter returns the generated MP3 and cleans its temporary files', async () => {
  let location;
  const audio = await synthesizeOpenAI('Texto', async ({script, input, output, instructionsPath, apiKey}) => {
    assert.match(script, /generate-devocional-openai\.py$/);
    assert.equal(await readFile(input, 'utf8'), 'Texto');
    assert.equal(await readFile(instructionsPath, 'utf8'), 'Instrucciones');
    assert.equal(apiKey, 'test-key');
    await writeFile(output, Buffer.from([1, 2, 3]));
    location = output;
    return 0;
  }, 'test-key', 'Instrucciones');
  assert.deepEqual(audio, Buffer.from([1, 2, 3]));
  await assert.rejects(readFile(location), {code:'ENOENT'});
});

test('OpenAI adapter rejects missing credentials, mismatches and empty MP3', async () => {
  await assert.rejects(synthesizeOpenAI('Texto', async () => assert.fail(), ''), /OPEN_AI_KEY/);
  await assert.rejects(synthesizeOpenAI('Texto', async () => 4, 'test-key'), /transcripción/);
  await assert.rejects(synthesizeOpenAI('Texto', async ({output}) => {
    await writeFile(output, '');
    return 0;
  }, 'test-key'), /audio vacío/);
});

test('ElevenLabs adapter uses local script with the expected text and reads its MP3', async () => {
  let location;
  const run = async ({script, input, output}) => {
    assert.match(script, /generate-devocional-elevenlabs\.py$/);
    assert.equal(await readFile(input, 'utf8'), 'Texto');
    await writeFile(output, Buffer.from([3, 2, 1]));
    location = output;
    return 0;
  };
  assert.deepEqual(await synthesizeElevenLabs('Texto', run), Buffer.from([3, 2, 1]));
  await assert.rejects(readFile(location), {code:'ENOENT'});
});

test('only the ElevenLabs quota exit code is eligible for fallback', async () => {
  await assert.rejects(synthesizeElevenLabs('Texto', async () => 3), ElevenLabsQuotaError);
  await assert.rejects(synthesizeElevenLabs('Texto', async () => 1),
    (error) => !(error instanceof ElevenLabsQuotaError) && /código 1/.test(error.message));
});
