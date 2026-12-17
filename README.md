# KottonCloud for Claude Code and Codex

Deploy a Node.js or Python web app directly from Claude Code or Codex on your Mac. [KottonCloud](https://kottoncloud.ai/) runs your app on its own server, so it stays online when you close your laptop.

**New apps start private.** Invite people by email and share the link. They sign in with Google, and you can remove their access later.

[Get started](https://kottoncloud.ai/start/?utm_source=github&utm_medium=referral&utm_campaign=github-readme) · [Docs](https://kottoncloud.ai/help/) · [Dashboard](https://app.kottoncloud.ai/dashboard) · [Install manually](#manual-installation) · [Update](#update)

**Invite-only beta.** Owners must be 18 or older and can [host up to three apps for free](https://kottoncloud.ai/pricing). [Check your access](https://app.kottoncloud.ai/start) or [join the waitlist](https://kottoncloud.ai/?utm_source=github&utm_medium=referral&utm_campaign=github-readme#join).

## Try a sample app

- [Share a Claude Code app privately](https://kottoncloud.ai/guides/share-claude-code-app-privately/?utm_source=github&utm_medium=referral&utm_campaign=github-readme). Deploy Club Roster, invite a guest and check that they can update attendance from their phone.
- [Deploy a Codex app without GitHub](https://kottoncloud.ai/guides/deploy-codex-app-without-github/?utm_source=github&utm_medium=referral&utm_campaign=github-readme). Publish Split Tab, a bill splitter, then change the app and deploy again at the same URL.

## Deploy your first app

Use Claude Code 2.1.295+ or an interactive Codex chat in the ChatGPT app. The plugin requires Git and Node.js 22 or later on your Mac, even for Python apps. You don’t need a GitHub account or a remote repository.

Open the chat where your app works. A single app in a subfolder works too. If the folder moved, open the existing folder. Paste this request.

> Deploy this app using kottoncloud.ai

Review the installation request. The KottonCloud plugin checks commands and file actions across projects in this tool to help protect passwords and API keys. You’ll approve the deployment plan separately.

If Codex asks you to trust the safety check, use **Review hooks** if shown or open **Settings → Hooks** in Codex. Review **KottonCloud** and choose **Trust** only if you agree. In Terminal, use `/hooks`. A chat reply cannot approve this check.

In Codex you can use the prompt without an @ mention. If the plugin is installed but unavailable, choose **Continue deployment** if offered or start one new chat in the same folder. In Claude Code, try `/reload-plugins` once. If setup still fails, use the [setup guide](https://kottoncloud.ai/llms.txt).

## Sign in and approve your Mac

1. Sign in at **app.kottoncloud.ai** with your invited Google account. If asked, choose **Create passkey** and follow the prompt to save it in a password manager that syncs. Use Touch ID or your Mac password if asked. If you save it only on this device, add a second passkey in the dashboard before creating an app.
2. On **app.kottoncloud.ai**, match the Mac name and fingerprint to your chat. If they differ, stop. Copy or type the code from the last chat message into that page. The plugin leaves your clipboard alone. Approve within 10 minutes. Never share your code or approval link.
3. When the browser says **You’re signed in**, reply `approved` in the same Codex chat. Claude Code usually continues automatically. If it’s still waiting, reply `approved`.

## Choose an app address

New apps use `mykotton.live` by default. You can also ask for `mykotton.com` or `mykotton.info` when you create an app. Check the full address in the plan before approving.

An app name is reserved across all three domains. Only the address you choose serves the app. Existing apps keep their current addresses. A recently deleted app can keep its address during the undo period. Choose restore to recover it, or use a new address for a fresh private app without the old data and invitations.

## Approve or change the plan

KottonCloud checks your account, address and price before asking you to create an app. If a file changed while the plan was being prepared, the plugin can check it again once.

Codex opens one review in your browser. Claude Code shows the review in chat when supported, otherwise in your browser. A browser review expires after five minutes.

Check the app, folder, address and who can open it. For a new app, check the server size, memory and storage. The plan shows what you pay today and an estimated monthly cost. Review any proposed file changes and save a copy of your work.

- **Approve and deploy** creates the new app. **Approve update** keeps your existing address, server and access settings.
- **Change plan** lets you request changes before you decide. Review the revised plan.
- **Cancel** stops deployment. Closing the review or letting it expire leaves the plan unapproved. If the review fails, follow the recovery step in chat and ask to retry when ready.

Use the review to approve. A reply in chat can’t approve the plan. Claude Code may propose settings to protect passwords and keys across projects. Your coding tool may still ask for permission to edit files or upload code.

## Open your app

After deploying, KottonCloud checks that the app responds. When the check passes, choose **Open app** in chat. A new app also opens a launch page on your Mac with a copy button for the app link. If that page doesn’t open, use the links in chat.

Choose **Invite users** to share a private app or **Manage access** to review public signup. Copying a link keeps the same access settings. Manage API keys in the dashboard and keep key values out of chat.

## Manual installation

Skip this section if the plugin is already active. The plugin is called **KottonCloud**. Its marketplace is still named `doorway` and its official source remains `doorway-cloud/doorway-plugin`. If you previously installed Doorway, start with [Update](#update).

### Claude Code

    claude plugin install kottoncloud --marketplace doorway-cloud/doorway-plugin

Continue in the same chat if the plugin is active. If needed, use `/reload-plugins` once. Ask to deploy with KottonCloud or run `/kottoncloud:deploy`.

### Codex

    codex plugin marketplace add doorway-cloud/doorway-plugin
    codex plugin add kottoncloud@doorway

Skip the first command if you already added the official source. If the name is in use by another source, check it before making any changes. If Terminal can’t find `codex`, replace it with `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`.

Continue in the app’s chat if KottonCloud is available. If Codex asks, review the KottonCloud entry as [described above](#deploy-your-first-app).

Ask Codex to deploy with KottonCloud. If a new chat is needed, open one in the same app folder and resend the request once. In Terminal, use `$kottoncloud:deploy-steps` or `/skills`.

## Update

Update only from the official source, `doorway-cloud/doorway-plugin`. Switching from Doorway keeps your apps, sign-in and passkeys. Keep only one copy active.

**Claude Code**

Run `claude plugin marketplace update doorway`, then `claude plugin list`.

- KottonCloud installed? Run `claude plugin update kottoncloud@doorway`.
- Name changed but no package listed? If you approve, run `claude plugin install kottoncloud@doorway` once.
- Doorway still active? Restart Claude Code and check again before switching.

**Codex**

1. Run `codex plugin list --json` **before updating**. Check whether `doorway@doorway` is installed from `doorway-cloud/doorway-plugin`.
2. Run `codex plugin marketplace upgrade doorway`. The old entry may disappear from the list while still installed.
3. If you confirmed the old installation, check that KottonCloud is available. To switch from Doorway, run `codex plugin remove doorway@doorway`. If KottonCloud is missing, run `codex plugin add kottoncloud@doorway`.

Start a new session. If Codex asks, [review the KottonCloud hook](#deploy-your-first-app).

## Remove from Codex

    codex plugin remove kottoncloud@doorway
    codex plugin marketplace remove doorway

Removing the plugin leaves your KottonCloud sign-in, key and settings on your Mac.

## Safety

- Review and launch pages open locally at `127.0.0.1`. Use them only for deployments you started. Never share those page addresses. Share the app link instead.
- Approve only sign-ins you started at **app.kottoncloud.ai**. If your passkey was saved for **app.doorway.cloud**, KottonCloud opens that window to use it. Keep your existing passkey. Enter your sign-in code only at **app.kottoncloud.ai**.
- The plugin checks commands and file actions in every project in the tool where you install it. It can block actions that would expose private keys or passwords, or access protected KottonCloud services and files. In Claude Code it also lets routine plugin tools run without asking every time.
- If your app requires a different plugin version, the deployment stops before uploading files. Open the dashboard and contact support for help with the same app.
- In Codex the check works only after you trust it. Codex may still allow file access if a check fails. Keep permission prompts enabled, review what you approve and avoid permanent approvals.
- Claude Code checks for a pending sign-in at the end of each turn. The plugin stores sign-in information in your Mac’s keychain and keeps a private connection key and settings outside your project.

## Access and beta limits

Private apps require an invitation or approval. Owners can choose **Public** under **People** in the dashboard to let anyone sign in with Google. Anonymous pages, inbound webhooks and public APIs are unavailable. KottonCloud does not back up app data during the beta. Keep a separate copy of important data.

## Questions

Something not working, or found a security problem? Write to founders@doorway.cloud.

## About this repository

This repository holds the released plugin only, so you can read what runs on your Mac. It is updated with each release.

The folder `plugin` is the package for Claude Code. The folder `codex-plugin` is the package for Codex.

Copyright 2026 Doorway.cloud. All rights reserved.

You may install the plugin and use it as this page describes. You may copy the two identity helper files, `plugin/skills/deploy-steps/doorway-identity.mjs` and `plugin/skills/deploy-steps/doorway_identity.py`, into your own apps, change them there, and share those apps. They come as they are, with no warranty. Everything else in this repository stays "All rights reserved".
