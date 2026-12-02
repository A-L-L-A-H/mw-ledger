#!/usr/bin/env node
/**
 * ROCK IT @ IT! — Developer CLI (v1)
 * Usage:
 *   npx tsx packages/cli/index.ts health [--url http://localhost:3000]
 *   npx tsx packages/cli/index.ts verify --workspace <id> --project <id> --stream <id> --api-key <key>
 *   npx tsx packages/cli/index.ts schema:export --workspace <id> --project <id> --api-key <key>
 */

function parseFlags(args: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token.startsWith('--') && i + 1 < args.length) {
      flags[token.slice(2)] = args[i + 1];
      i += 1;
    }
  }
  return flags;
}

async function main() {
  const [, , command = 'help', ...rest] = process.argv;
  const flags = parseFlags(rest);
  const baseUrl = (flags.url || process.env.ROCKIT_URL || 'http://localhost:3000').replace(/\/$/, '');
  const apiKey = flags['api-key'] || process.env.ROCKIT_API_KEY || '';

  if (command === 'health') {
    const res = await fetch(`${baseUrl}/v1/health`);
    const body = await res.json();
    console.log(JSON.stringify(body, null, 2));
    return;
  }

  if (command === 'verify') {
    const { workspace, project, stream } = flags;
    if (!workspace || !project || !stream || !apiKey) {
      console.error('Required: --workspace <id> --project <id> --stream <id> --api-key <key>');
      process.exit(1);
    }
    const res = await fetch(
      `${baseUrl}/v1/workspaces/${workspace}/projects/${project}/ledger/streams/${encodeURIComponent(stream)}/verify`,
      { headers: { 'X-API-Key': apiKey } }
    );
    const body = await res.json();
    console.log(JSON.stringify(body, null, 2));
    if (!res.ok || !(body as { report?: { valid?: boolean } }).report?.valid) {
      process.exit(2);
    }
    return;
  }

  if (command === 'schema:export') {
    const { workspace, project } = flags;
    if (!workspace || !project || !apiKey) {
      console.error('Required: --workspace <id> --project <id> --api-key <key>');
      process.exit(1);
    }
    const res = await fetch(
      `${baseUrl}/v1/workspaces/${workspace}/projects/${project}/models/export`,
      { headers: { 'X-API-Key': apiKey } }
    );
    const body = await res.json();
    console.log(JSON.stringify(body, null, 2));
    return;
  }

  console.log(`ROCK IT @ IT! CLI (v1) — Every Act Leaves a Trace.
Commands:
  health           Check platform health and active signing key
  verify           Verify stream sequence, hash chain, and signatures
  schema:export    Export project model schemas as JSON bundle`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
