import { getClient, assertPolicy, registerMcpServers, registerAgent, runIncident, resumeSession, switchRootModel } from './client.js';

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'help';
  const client = getClient();

  switch (cmd) {
    case 'register': {
      const policy = assertPolicy();
      await registerMcpServers(client, policy);
      await registerAgent(client, policy);
      console.log('[aegis] registration complete.');
      break;
    }
    case 'run-demo': {
      const coldStart = process.argv.includes('--cold-start');
      const last = process.argv.at(-1) ?? '';
      const incident = (last === 'bad-env-var' ? 'bad-env-var' : 'timeout-regression') as 'timeout-regression' | 'bad-env-var';
      await runIncident(client, incident, coldStart);
      break;
    }
    case 'assert-policy': {
      assertPolicy();
      console.log('[aegis] risk-policy.yaml is internally consistent and fail-closed.');
      break;
    }
    case 'resume': {
      // Reconnect survival: pick up the saved session's turn stream
      // from after the last sequence number the previous process saw.
      await resumeSession(client);
      break;
    }
    case 'switch-model': {
      const agentId = process.argv[3] ?? 'aegis-root';
      const newModel = process.argv[4];
      if (!newModel) {
        console.error('usage: aegis switch-model [agentId] <new-model>');
        process.exit(1);
      }
      await switchRootModel(client, agentId, newModel);
      break;
    }
    case 'help':
    default:
      console.log(`aegis — on-call incident commander agent on TrueForge

Commands:
  register         Register AEGIS agent + 4 MCP servers with TrueForge. Idempotent.
  run-demo         Start a session and run a demo incident.
                   Flags: --cold-start (no saved agent; use inline spec)
                   Arg: timeout-regression | bad-env-var
  assert-policy    Assert risk-policy.yaml is fail-closed and matches MCP configs.
  resume           Reconnect to a saved session's turn stream (real reconnect survival).
  switch-model    Operator-driven mid-session root model switch.
                   Usage: switch-model [agentId] <new-model-name>
                   Takes effect on the NEXT turn in any session bound to the agent.

Environment:
  TRUEFORGE_BASE_URL=${process.env.TRUEFORGE_BASE_URL ?? 'http://localhost:8790'}
  AEGIS_ROOT_MODEL=${process.env.AEGIS_ROOT_MODEL ?? 'openai/gpt-5.6-sol'}
  AEGIS_SUBAGENT_MODEL=${process.env.AEGIS_SUBAGENT_MODEL ?? 'openai/gpt-5.6-luna'}
`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
