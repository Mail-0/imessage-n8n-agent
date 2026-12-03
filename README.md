# How do I build an iMessage agent with n8n?

Run an AI Agent workflow in your own n8n instance and connect it to iMessage through Keiki. Your workflow, model credential, and tools stay on your server; Keiki runs the line, conversation, and team inbox.

The starter helps customers of a fictional reporting product export, share, and schedule reports. Its AI Agent calls a read-only workflow tool for product facts.

## Run and import

In Keiki, create an agent with the **external** harness and copy its ID. Leave `KEIKI_SIGNING_SECRET` blank to verify Keiki’s Ed25519 signature. If you generate a signing secret in Keiki, put it in `.env` to use HMAC instead.

```sh
git clone https://github.com/Mail-0/imessage-n8n-agent.git
cd imessage-n8n-agent
cp .env.example .env
# In .env, set KEIKI_AGENT_ID to your Keiki agent's ID.
# Set WEBHOOK_URL to the public HTTPS base URL of your reverse proxy.
docker compose up --build -d
```

1. On your public HTTPS reverse proxy, forward only `POST /webhook/keiki/turn` to the local n8n service. Keep the editor and all other routes private. If you change `WEBHOOK_URL` after starting n8n, run `docker compose up -d` to apply it.
2. Open [localhost:5678](http://localhost:5678), set up the local owner account, make a new workflow, and choose **Import from File** in the workflow menu. Select `workflow.json`.
3. Open **Chat model**, create or select an OpenAI credential, and set your API key. This credential stays in n8n. The default model is `gpt-4.1-mini`; set `OPENAI_MODEL` to choose another tool-capable model.
4. Save and **Publish** the workflow.
5. In Keiki, select [push mode](https://onkeiki.com/docs/external-harness#configure-an-agent) and paste the **Production URL** ending in `/webhook/keiki/turn`, not the test URL. [Attach an iMessage line](https://onkeiki.com/docs/channels#imessage-lines) and text “How do I schedule a report?”

## How a text becomes a reply

The workflow verifies Keiki’s signature over the original webhook bytes, checks the agent ID, and returns `202` before running the AI Agent. The agent sees the inbound text and recent conversation history, not the turn token. The last node uses that short-lived token to send the reply and close the turn. Invalid dispatches never reach the model, and silent turns are completed without a reply.

## Customize and test

Edit the system prompt on **Report help agent** and replace **lookup_report_help** with your product’s read-only tool. The included image installs and allowlists the Keiki adapter used by the two Code nodes; this workflow expects the included self-hosted setup, not the managed n8n Cloud runner.

From the repo root, run the integration test with Node.js 24 and Docker Compose:

```sh
node --test test/workflow.test.mjs
```

The test imports and publishes the workflow in Docker. It sends signed turns and checks the actual webhook responses, agent/tool run, authenticated reply, and completion against local fixtures.

## FAQ

**What should I expose to the internet?** Only the production webhook path. The compose file binds n8n to the local machine and allows trusted Code nodes to read the environment for Keiki configuration. Use a dedicated instance with trusted editors and workflows. Do not provide untrusted users with editor access.

**Does n8n save the turn token?** The workflow and Compose disable execution-data saving. Keep those settings off; a saved execution can contain the webhook headers or verified turn data.

**Does the starter have durable execution or cancellation?** No. This starter acknowledges arrivals and cancellations but does not merge or interrupt runs. Reply calls use a stable idempotency key; there is no durable ingress deduplication or restart-safe queue. Keep tools read-only until you add those controls.

## Links

- [Keiki template](https://onkeiki.com/templates/imessage-n8n-agent?ref=gh-imessage-n8n-agent)
- [External harness docs](https://onkeiki.com/docs/external-harness)
- [n8n AI Agent docs](https://docs.n8n.io/integrations/builtin/cluster-nodes/root-nodes/n8n-nodes-langchain.agent/)

## License

[MIT](LICENSE).
