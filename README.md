# customer-email-agent

A small TypeScript program that shows an agent loop.

A customer email asks to fix a reported bug and reply. The program gives the model the email, the repository location, the allowed tools, and the stop conditions. On each turn the model chooses the next action. The tool result goes back to the model. The loop stops when the work is done, or when a limit or a safety rule says to stop. Every step is recorded. The reply is drafted and left unsent for a person to confirm.

This sample is meant to be read as one finished piece of work: a loop that chooses the next step, uses tools, and stops cleanly.

## Run the demo

Node.js 22 or newer is required.

```bash
npm install
npm run demo
npm test
```

`npm run demo` copies `sample/checkout` into `work/checkout`, then runs the loop on `sample/email.txt`. The sample starts with a failing test: coupon `SAVE10` adds 10 percent instead of subtracting it.

The demo model is the default when `AGENT_MODEL` is unset, and when it is set to `demo`. It needs no API key. A `.env` file copied from `.env.example` sets `AGENT_MODEL=openai`, so leave that file out, or set `AGENT_MODEL=demo`, when you want the deterministic path:

```bash
AGENT_MODEL=demo npm run demo
```

The demo model searches for `SAVE10`, reads the source, runs the tests, edits the coupon function, runs the tests again, and drafts a reply. The loop stops when the tests pass and the reply is drafted. The reply is written to the run folder and is not sent.

A successful demo run prints six steps and then:

```text
Stopped: verified_and_drafted
Tests verified: true
Reply sent: false
```

Each run writes `steps.jsonl`, `summary.json`, and, when a draft exists, `draft-reply.txt` under `runs/`.

## The loop

1. The model receives the email, the repository path, the allowed tools, the stop conditions, and the results of earlier tools.
2. The model returns one next action.
3. A policy check runs before the tool. A blocked action stops the loop and is recorded.
4. An allowed tool runs, and its result is added to the history for the next turn.
5. The loop stops when the fix is verified by tests and a reply has been drafted.

The loop lives in `src/loop.ts`. The demo model is in `src/demo-model.ts`. The tools are in `src/tools.ts`. The policy is in `src/policy.ts`.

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
- the model fails to choose an action

Source edits needed to fix the reported bug are allowed. The drafted reply stays unsent for a person to confirm.

## Use a real model

The demo model is the default, including when no API key is set.

At startup the program reads `.env` from the project root. A variable already set in the environment is kept.

Copy the example, then put the key in `.env`:

```bash
cp .env.example .env
```

The normal path is `AGENT_MODEL=openai` and `OPENAI_API_KEY`. `OPENAI_BASE_URL` and `OPENAI_MODEL` are optional. Then run:

```bash
npm run demo
```

You can also set the same names in the environment:

```bash
AGENT_MODEL=openai OPENAI_API_KEY=... npm run demo
```

A custom model can implement `AgentModel` in `src/types.ts`: `choose` receives the email, repository path, allowed tools, stop conditions, and prior tool results, and returns one action.

## Process a local mailbox

`npm run process` runs the mailbox chain without signing in. It copies the sample messages into `work/local-mailbox`, handles each one, and prints a plain report. Important mail is listed first, with a summary and a handling suggestion. A message that asks for a reply gets a draft that is not sent. Clear spam is moved into `trash` and can be moved back. Newsletters and ordinary mail go to `processed`.

```bash
npm run process
npm run watch -- --local
```

`npm run watch -- --local` keeps checking `work/local-mailbox/inbox`. A directory path can follow `--local`. Put `.txt` messages in that inbox.

To process your own folder of message text files:

```bash
npm run process -- /path/to/mailbox
```

That folder should contain `inbox` with `.txt` files. Each file uses `From`, `Subject`, a blank line, and the body.

## Watch a mailbox

`npm run watch` checks Gmail or Outlook on an interval. Configuration comes from `.env` in the project root. Hotmail and Outlook.com use the Outlook settings. A personal Microsoft account uses `OUTLOOK_TENANT_ID=consumers`.

Copy `.env.example` to `.env`. Set `MAILBOX=outlook` or `MAILBOX=gmail`, and fill in the client id. For Outlook, `OUTLOOK_CLIENT_ID` is enough to start login. For Gmail, also set `GMAIL_CLIENT_SECRET`. Then run `npm run login -- outlook` or `npm run login -- gmail`. The command prints a browser address. After you sign in, the access token and refresh token are written back to `.env`. You can also paste `OUTLOOK_ACCESS_TOKEN` or `OUTLOOK_REFRESH_TOKEN` yourself.

`WATCH_OUTLOOK=1` and `WATCH_GMAIL=1` can turn each mailbox on. `TRASH_SPAM=0` leaves spam in place. `POLL_SECONDS` sets the check interval.

The first check handles unread inbox mail. Later checks handle messages that were not seen before. Results are printed in the terminal.

Each handled message gets a category, an importance of important, normal, or low, a short summary, and a handling suggestion. A message that asks for a reply gets a local draft. The draft is not sent.

Clear spam, such as a prize claim or a password check that points at a link, is moved to trash or Deleted Items when that setting is on. It can be restored from there. Newsletters are summarized and left in the inbox. Ordinary mail is not deleted.

Login asks for Gmail modify access or Outlook read-write access, so spam can be moved. An earlier read-only login needs to sign in again.

`npm run mail` reads one chosen message and writes the same kind of local handling note.
