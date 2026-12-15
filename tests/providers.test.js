/**
 * Provider SDK loading.
 *
 * The package is "type": "module", so the peer SDKs (openai, @anthropic-ai/sdk)
 * must be loaded with import(), not require(). To exercise real module
 * resolution without adding a dependency, each test copies src/ into a temp
 * directory and drops a stub SDK into that directory's node_modules.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

const CJS_CLASS = (body) => `
module.exports = class Client {
  constructor(opts) { this.opts = opts; }
  ${body}
};`;

const ESM_CLASS = (body) => `
export default class Client {
  constructor(opts) { this.opts = opts; }
  ${body}
}`;

const OPENAI_BODY = `get chat() { return { completions: { create: async (p) => ({
  model: p.model, choices: [{ message: { content: 'hi from openai:' + this.opts.apiKey }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 5 } }) } }; }`;
const ANTHROPIC_BODY = `get messages() { return { create: async (p) => ({
  model: p.model, content: [{ text: 'hi from anthropic:' + this.opts.apiKey }], stop_reason: 'end_turn',
  usage: { input_tokens: 10, output_tokens: 5 } }) }; }`;

/** Run fn(srcUrlBase) against a temp copy of src/ with the given stub packages. */
async function withSandbox(stubs, fn) {
  const dir = await mkdtemp(join(tmpdir(), 'terse-providers-'));
  try {
    await cp(SRC, join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'package.json'), '{"type":"module"}');
    for (const [name, files] of Object.entries(stubs)) {
      const pkgDir = join(dir, 'node_modules', name);
      await mkdir(pkgDir, { recursive: true });
      for (const [file, text] of Object.entries(files)) await writeFile(join(pkgDir, file), text);
    }
    return await fn((rel) => import(pathToFileURL(join(dir, 'src', rel)).href));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const cjsPkg = (name, body) => ({
  [name]: { 'package.json': JSON.stringify({ name, main: 'index.js' }), 'index.js': CJS_CLASS(body) },
});
const esmPkg = (name, body) => ({
  [name]: { 'package.json': JSON.stringify({ name, type: 'module', exports: './index.js' }), 'index.js': ESM_CLASS(body) },
});

const msgs = [{ role: 'user', content: 'hello' }];

for (const [label, make] of [['CJS', cjsPkg], ['ESM', esmPkg]]) {
  test(`OpenAIProvider.chat loads an installed ${label} openai SDK`, async () => {
    await withSandbox(make('openai', OPENAI_BODY), async (load) => {
      const { OpenAIProvider } = await load('providers/openai.js');
      const res = await new OpenAIProvider({ apiKey: 'k1' }).chat(msgs);
      assert.equal(res.content, 'hi from openai:k1');
      assert.equal(res.usage.input, 10);
    });
  });

  test(`AnthropicProvider.chat loads an installed ${label} @anthropic-ai/sdk`, async () => {
    await withSandbox(make('@anthropic-ai/sdk', ANTHROPIC_BODY), async (load) => {
      const { AnthropicProvider } = await load('providers/anthropic.js');
      const res = await new AnthropicProvider({ apiKey: 'k2' }).chat(msgs);
      assert.equal(res.content, 'hi from anthropic:k2');
      assert.equal(res.usage.output, 5);
    });
  });
}

test('providers still give the install hint when the SDK is genuinely missing', async () => {
  await withSandbox({}, async (load) => {
    const { OpenAIProvider } = await load('providers/openai.js');
    const { AnthropicProvider } = await load('providers/anthropic.js');
    await assert.rejects(new OpenAIProvider({ apiKey: 'x' }).chat(msgs), /Install openai to use the OpenAI provider/);
    await assert.rejects(
      new AnthropicProvider({ apiKey: 'x' }).chat(msgs),
      /Install @anthropic-ai\/sdk to use the Anthropic provider/,
    );
  });
});

test('a broken installed SDK surfaces its real error, not the install hint', async () => {
  const broken = { openai: { 'package.json': '{"name":"openai","main":"index.js"}', 'index.js': 'throw new Error("boom in sdk");' } };
  await withSandbox(broken, async (load) => {
    const { OpenAIProvider } = await load('providers/openai.js');
    await assert.rejects(new OpenAIProvider({ apiKey: 'x' }).chat(msgs), /boom in sdk/);
  });
});
