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

The normal path is `AGENT_MODEL=openai` and `OPENAI_API_KEY`. `OPENAI_BASE_URL` and `OPENAI_MODEL` are optional. Then run:

```bash
npm run demo
```

You can also set the same names in the environment:

```bash
AGENT_MODEL=openai OPENAI_API_KEY=... npm run demo
```

A custom model can implement `AgentModel` in `src/types.ts`: `choose` receives the email, repository path, allowed tools, stop conditions, and prior tool results, and returns one action.

## Read a mailbox message

`npm run demo` still reads `sample/email.txt`. To read one message from Gmail or Outlook, set `MAILBOX` in `.env` and run:

```bash
npm run mail
```

Set `MAILBOX=gmail` or `MAILBOX=outlook`.

For Gmail, set `GMAIL_ACCESS_TOKEN`, or set `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN`.

For Outlook, set `OUTLOOK_ACCESS_TOKEN`, or set `OUTLOOK_CLIENT_ID` and `OUTLOOK_REFRESH_TOKEN`. `OUTLOOK_CLIENT_SECRET` is sent when it is set. `OUTLOOK_TENANT_ID` defaults to `common`.

Set `MAIL_MESSAGE_ID` to choose a message. `GMAIL_MESSAGE_ID` and `OUTLOOK_MESSAGE_ID` also work for their own mailbox. If no message id is set, the program reads the newest inbox message it can list.

The command only reads mail. It does not send, delete, or change mailbox messages, and it does not create a draft on the server. The reply draft is saved under `runs/`. Console output for `npm run mail` summarizes the message and hides the body.

## Watch mailboxes

`npm run settings` starts the local settings page and the always-on-top mail panel. `npm run watch` starts the same service and panel without opening the browser.

The settings page is served only on this machine. Mailbox client ids, secrets, and login tokens are stored under `~/Library/Application Support/CustomerEmailAgent/`, outside the repository.

Choose Gmail, Outlook, or both. Save the client id, and the client secret when the provider issued one. Then use the browser login button. The program starts the consent flow and keeps the returned tokens locally. It does not ask for a pasted access token.

On the first check, messages already in the inbox are remembered and left alone. Later messages are read, passed through the existing loop, and saved as a local draft. Mail is not sent, and mailbox messages are not changed.

The panel stays above other windows. It shows a notice when a new message arrives, then the processing result. Its background is a rounded shape that is not fully transparent. Dragging stops at every screen edge, including the far right, so the whole window stays on screen.

Menu bar item `CE` can show or hide the panel, open settings, or reveal the latest draft. Clicking the panel opens the settings page.

Gmail login needs a Google Cloud project with the Gmail API enabled, an OAuth consent screen, and a Desktop app client id and secret. Outlook login needs a Microsoft app registration with a client id, the Mobile and desktop platform redirect `http://localhost`, and public client flows allowed. A client secret is optional for Outlook.
