# customer-email-agent

A small TypeScript program that shows an agent loop.

A customer email asks to fix a reported bug and reply. The program gives the model the email, the repository location, the allowed tools, and the stop conditions. On each turn the model chooses the next action. The tool result goes back to the model. Every step is recorded.

## Run the demo

```bash
npm install
npm run demo
npm test
```

`npm run demo` copies `sample/checkout` into `work/checkout`, then runs the loop. The sample starts with a failing test: coupon `SAVE10` adds 10 percent instead of subtracting it. The sample email is `sample/email.txt`.

The demo uses a deterministic model. It searches for `SAVE10`, reads the source, runs the tests, edits the coupon function, runs the tests again, and drafts a reply. The loop stops when the tests pass and the reply is drafted. The reply is written to the run folder and is not sent.

Each run writes `steps.jsonl`, `summary.json`, and, when a draft exists, `draft-reply.txt` under `runs/`.

## Tools

- `read_file`
- `search_code`
- `edit_file`
- `run_tests`
- `draft_reply`

## Stop conditions

The loop stops when:

- the fix is verified by tests and a reply is drafted
- the step limit (12) or the time limit (30 seconds) is hit
- a permission is missing, for example sending mail or reading outside the repository
- an action would change stored data, such as editing `data/orders.json`
- the action is outside the email request

Source edits needed to fix the reported bug are allowed. The drafted reply stays unsent for a person to confirm.

## Use a real model

The demo model is the default, including when no API key is set.

At startup the program reads `.env` from the project root. A variable already set in the environment is kept.

Copy the example, then put the key in `.env`:

```bash
cp .env.example .env
```

Set `AGENT_MODEL` to `openai` or `anthropic`, and set `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. Then run:

```bash
npm run demo
```

You can also set the same names in the environment:

```bash
AGENT_MODEL=openai OPENAI_API_KEY=... npm run demo
AGENT_MODEL=anthropic ANTHROPIC_API_KEY=... npm run demo
```

Optional settings: `OPENAI_BASE_URL`, `OPENAI_MODEL`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`.

A custom model can implement `AgentModel` in `src/types.ts`: `choose` receives the email, repository path, allowed tools, stop conditions, and prior tool results, and returns one action.

`AGENT_MODEL=auto` uses OpenAI when `OPENAI_API_KEY` is set, otherwise Anthropic when `ANTHROPIC_API_KEY` is set, otherwise the demo model.
