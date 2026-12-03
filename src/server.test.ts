import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';

import { createServer, type ServerDeps } from './server.ts';

import type { TokenDeps } from './auth.ts';
import type { GraphqlFn } from './github/client.ts';

const noToken: TokenDeps = {
  store: { get: () => null, set: vi.fn(), clear: () => false },
  gh: async () => Promise.resolve(null),
  env: {},
  now: Date.now,
};

async function connect(deps: ServerDeps): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(deps).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}

function firstText(res: Awaited<ReturnType<Client['callTool']>>): string {
  const content = res.content as { type: string; text?: string }[];
  return content.find((c) => c.type === 'text')?.text ?? '';
}

describe('MCP server', () => {
  it('lists the five tools', async () => {
    const client = await connect({ tokenDeps: noToken });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'explain_metric',
      'list_widgets',
      'render_report',
      'report_link',
      'scan_github',
    ]);
  });

  it('offers redaction on both report tools', async () => {
    const client = await connect({ tokenDeps: noToken });
    const { tools } = await client.listTools();
    for (const name of ['scan_github', 'render_report']) {
      const props = tools.find((t) => t.name === name)?.inputSchema.properties ?? {};
      expect(Object.keys(props)).toContain('redact');
    }
  });

  it('asks for a scan before redrawing', async () => {
    const client = await connect({ tokenDeps: noToken });
    const res = await client.callTool({ name: 'render_report', arguments: { format: 'card' } });
    expect(res.isError).toBe(true);
    expect(firstText(res)).toContain('scan_github first');
  });

  it('lists formats, presets and widgets', async () => {
    const client = await connect({ tokenDeps: noToken });
    const res = await client.callTool({ name: 'list_widgets', arguments: { format: 'page' } });
    expect(firstText(res)).toContain('| profile |');
    expect(firstText(res)).toContain('collaborator');
  });

  it('refuses an unknown format before scanning', async () => {
    const client = await connect({ tokenDeps: noToken });
    const res = await client.callTool({ name: 'scan_github', arguments: { format: 'poster' } });
    expect(res.isError).toBe(true);
  });

  it('asks the person to sign in when there is no token, without calling GitHub', async () => {
    const graphqlFn = vi.fn();
    const client = await connect({
      tokenDeps: noToken,
      graphqlFn: graphqlFn as unknown as GraphqlFn,
    });
    const res = await client.callTool({ name: 'scan_github', arguments: {} });
    expect(res.isError).toBe(true);
    expect(firstText(res)).toContain('npx showoffer login');
    expect(graphqlFn).not.toHaveBeenCalled();
  });

  it('never puts the token in an error message', async () => {
    const tokenDeps: TokenDeps = { ...noToken, env: { GITHUB_TOKEN: 'ghp_secret123' } };
    const graphqlFn = vi.fn(async () =>
      Promise.reject(Object.assign(new Error('Bad credentials'), { status: 401 })),
    );
    const client = await connect({ tokenDeps, graphqlFn: graphqlFn as unknown as GraphqlFn });
    const res = await client.callTool({
      name: 'scan_github',
      arguments: { period: '3m', repos: ['acme/web'] },
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).not.toContain('ghp_secret123');
  });

  it('explains a metric and links the site', async () => {
    const client = await connect({ tokenDeps: noToken });
    const res = await client.callTool({
      name: 'explain_metric',
      arguments: { name: 'time to merge' },
    });
    expect(firstText(res)).toContain('Lower is better.');
    expect(firstText(res)).toContain('showoffer.tech');
  });

  it('gives the report link with MCP tags', async () => {
    const client = await connect({ tokenDeps: noToken });
    const res = await client.callTool({ name: 'report_link', arguments: {} });
    expect(firstText(res)).toContain('https://showoffer.tech/report-generator?utm_source=mcp');
  });
});
