<!-- cli-plugin/plugin/skills/deploy-steps/agents-note.md: the deploy adds the part from doorway:start to doorway:end to the project's AGENTS.md. -->

<!-- doorway:start -->
## Doorway

This app runs on Doorway: on its own VM, behind Doorway's sign-in gate, where every visitor signs in with Google and only people the owner invited get in. Keep to these rules in every change, so the app still runs after its next deploy:

- `Procfile` lists each long-running part (`web` serves visitors), `deploy.sh` only installs and builds, and `GET /health` answers 200 `{"ok":true}` only when every part works, 503 when not, and needs no sign-in.
- Listen on 127.0.0.1 at `$PORT`, never on 0.0.0.0.
- Write every file the app keeps under `DATA_DIR` (`/srv/app/data`). The code folder is replaced at each deploy.
- Read keys from environment variables. Never put a key value in code or the repository, and never read `.env` files. The owner adds key values on the Doorway dashboard.
- Don't build sign-in: read the visitor from the `Doorway-Identity` header with the project's `doorway-identity.mjs` or `doorway_identity.py`, and keep each person's data apart by its `sub`.
- Nothing outside the gate can call the app: no public pages, public API or webhooks. The app calls other services itself.
- The VM has Node.js 26 and Python 3, no root, and reaches the internet only on ports 80 and 443.

The Doorway plugin's `app-rules` skill has the full rules, and its deploy puts a change on the VM. Doorway's deploy keeps this section up to date: write your own notes outside it.
<!-- doorway:end -->
