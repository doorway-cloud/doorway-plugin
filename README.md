# KottonCloud for Claude Code and Codex

Deploy a Node.js or Python web app from your Mac. New apps start private. You choose who can sign in.

[Check my access](https://app.kottoncloud.ai/start) · [Start guide](https://kottoncloud.ai/start/) · [Dashboard](https://app.kottoncloud.ai/dashboard) · [Help](https://kottoncloud.ai/help/)

During the beta, invited owners aged 18 or older can deploy up to three apps for free. Sign in with your invited Google account. The plan shows what you pay today and an estimated monthly cost.

## Deploy your first app

Go back to the chat where you built your app and paste this request.

> Deploy this app with KottonCloud. Check the app folder first. Follow https://kottoncloud.ai/llms.txt and ask before installing anything. Show me the app, destination and cost. Wait for my approval of the plan.

If the plugin is active, just say “Deploy this app with KottonCloud.”

You may see **Doorway** during setup. KottonCloud still uses the official plugin ID `doorway` and this repository. The plugin checks actions across projects in your coding tool to help protect passwords and API keys. Review the request before installing.

You’ll need Git, Node.js 22 or later even for Python apps, and either Claude Code 2.1.295 or later or interactive Codex in the ChatGPT app. You don’t need a GitHub account.

## Sign in and approve your Mac

1. Choose your invited Google account. If asked, click **Create passkey**. Check the window at **app.doorway.cloud** and follow the prompts. Use Touch ID or your Mac password when asked. Save the passkey in a password manager that syncs. If you save it only on this device, add a second passkey in the dashboard before creating an app.
2. On **app.kottoncloud.ai**, match the Mac name and fingerprint to your chat. If they differ, stop. Paste the code with ⌘V if the plugin copied it, or enter the code from your chat. Approve within 10 minutes. Never share your code or approval link.
3. Return to the chat. If it’s waiting for a reply, say `approved` after the browser confirms approval.

## Choose an app address

With plugin 0.12.5 or later, ask for one address when you create an app. For example, “Deploy this app with KottonCloud at my-planner.mykotton.info.” You can choose `mykotton.live` (the default), `mykotton.com` or `mykotton.info`. Check the full address in the plan before approving.

An app name is reserved across all three domains. Only the address you choose serves the app. Existing apps keep their current addresses.

## Review the plan

Check the app, folder, address, access, server size, memory, storage, cost and proposed changes. Save a copy of your work before approving. Claude Code may propose settings to protect passwords and keys across projects. Your coding tool may also ask before creating an app, editing files or uploading code.

After deployment, KottonCloud checks that the app responds. Open the link when your coding tool says the app is ready. Manage access and API keys in the dashboard. Keep key values out of chat.

## Manual installation

Skip this section if your coding tool already installed the plugin. Otherwise, run the commands for your tool in Terminal.

### Claude Code

    claude plugin install doorway --marketplace doorway-cloud/doorway-plugin

In Claude Code, run `/reload-plugins` or start a new session in the existing app folder. Ask to deploy with KottonCloud or run `/doorway:deploy`.

### Codex

    codex plugin marketplace add doorway-cloud/doorway-plugin
    codex plugin add doorway@doorway

Skip the first command if you already added the official source. If the name is in use by another source, check it before making any changes. If Terminal can’t find `codex`, replace it with `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`.

Start an interactive session in the existing app folder. If Codex asks to review the plugin’s safety check, select **Review hooks**. You can also open **Settings → Hooks** in the ChatGPT app or `/hooks` in Terminal. Review only this plugin’s entry and choose **Trust** if you agree.

Ask Codex to deploy with KottonCloud. If you need to select the skill, use the @ picker in the app, or enter `$doorway:deploy-steps` or use `/skills` in Terminal.

## Update

**Claude Code**

    claude plugin marketplace update doorway
    claude plugin update doorway@doorway

**Codex**

    codex plugin marketplace upgrade doorway

Start a new session after updating. If Codex asks to review the updated safety check, review this plugin’s entry again. Check the version with `codex plugin list` or `claude plugin list`.

## Remove from Codex

    codex plugin remove doorway@doorway
    codex plugin marketplace remove doorway

Removing the plugin leaves your KottonCloud sign-in, key and settings on your Mac.

## Safety

- Approve only sign-ins you started. Use **app.kottoncloud.ai** for the dashboard and Mac approval. The passkey window stays on **app.doorway.cloud** so existing passkeys keep working.
- The plugin checks commands and file actions in every project in the tool where you install it. It can block actions that would expose private keys or passwords. In Claude Code it also lets routine plugin tools run without asking every time.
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
