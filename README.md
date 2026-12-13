# Doorway plugin for Claude Code and Codex

Deploy a Node.js or Python web app from your Mac. Doorway runs it on a private server. Only you and people you invite can open it with Google sign-in.

[Deploy your first app](https://doorway.cloud/start/) · [Dashboard](https://app.doorway.cloud/dashboard) · [Help](https://doorway.cloud/help/)

**Private beta** — Anyone can install the plugin. To deploy, you must be 18 or older and have an invitation for your Google account. Up to three apps are free during the beta. The plan includes an estimated monthly cost. Doorway will tell you before it charges anything.

## Get started

Open the app’s folder in Claude Code or Codex and send the following request.

> Deploy this app with Doorway. Follow https://doorway.cloud/llms.txt and ask before installing anything. Let me approve the plan before you deploy.

The official plugin comes from this repository. It checks actions across projects in your coding tool to help keep passwords and API keys private. Review the setup request before installing. If the plugin is already active, just say “Deploy this app with Doorway.”

You’ll need Git, Node.js 22 or later even for Python apps, and either Claude Code 2.1.295 or later or the Codex that comes with the ChatGPT app. You don’t need a GitHub account.

## Manual installation

If your coding tool installed the plugin for you, skip the install commands. Otherwise run the commands for your tool in Terminal.

### Claude Code

    claude plugin install doorway --marketplace doorway-cloud/doorway-plugin

In Claude Code, run `/reload-plugins` or start a new session in the app folder. Ask to deploy with Doorway or run `/doorway:deploy`.

### Codex

    codex plugin marketplace add doorway-cloud/doorway-plugin
    codex plugin add doorway@doorway

Skip the first command if you already added the official source. If the name is in use by another source, check it before making any changes. If Terminal can’t find `codex`, replace it with `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`.

Start a new interactive session in your app’s folder. Codex asks separately before it runs Doorway’s safety check. If you haven’t trusted it yet, review only the Doorway entry under **Settings → Hooks** in the ChatGPT app or **Review hooks** (`/hooks`) in Terminal. Choose **Trust** if you agree. Doorway’s tools wait until that check can run.

Ask Codex to deploy with Doorway. If you need to select the skill, use the @ picker in the app, or enter `$doorway:deploy-steps` or use `/skills` in Terminal. Use an interactive session for your first sign-in.

## Approve your Mac and review the plan

1. Sign in with the invited Google account and create a passkey. If the passkey stays only on this device, add a second passkey on your dashboard.
2. Check that the Mac name and fingerprint on **app.doorway.cloud** match your chat. If the plugin copied the code, it replaced your clipboard contents. Paste it with ⌘V or type the code shown in chat. Approve within 10 minutes. Never share your code or approval link.
3. When the browser confirms approval, reply `approved` in Codex. Claude Code normally continues automatically. If it pauses, reply `approved`.
4. Check the address, access, VM size, memory, storage, price and proposed changes. Save a copy of your work before you approve. In Claude Code, the plan may also propose updating settings to protect passwords and keys across projects. Your coding tool may still ask before creating the app, editing files or uploading code.
5. Once your code is deployed, Doorway checks that the app responds. Open the private link when your tool says it’s ready. Use the dashboard to invite people and add API keys. Keep key values out of chat.

## Update

**Claude Code**

    claude plugin marketplace update doorway
    claude plugin update doorway@doorway

**Codex**

    codex plugin marketplace upgrade doorway

Start a new session after updating. If Codex asks to review the updated safety check, review the Doorway entry again. Check the version with `codex plugin list` or `claude plugin list`.

## Remove from Codex

    codex plugin remove doorway@doorway
    codex plugin marketplace remove doorway

Removing the plugin leaves your Doorway sign-in, key and settings on your Mac.

## What to know about safety

- Only approve sign-ins you started yourself. Doorway uses **app.doorway.cloud** for your dashboard and Mac approval and **signin.doorway.cloud** for visitors.
- The plugin checks commands and file actions in every project in the tool where you install it. It can block actions that would expose private keys or passwords. In Claude Code it also lets routine Doorway tools run without asking every time.
- In Codex the check works only after you trust it. Codex may still allow file access if a check fails. Keep permission prompts enabled, review what you approve, and avoid permanent approvals.
- Claude Code checks for a pending Doorway sign-in at the end of each turn so it can resume automatically. Doorway stores sign-in information in your Mac’s keychain and keeps a private connection key and settings outside your project.

## Beta limits

Only invited visitors can open an app. Public pages, incoming webhooks and public APIs are unavailable. Doorway does not back up app data in the beta. Keep a copy of important data.

## Questions

Something not working, or found a security problem? Write to founders@doorway.cloud.

## About this repository

This repository holds the released plugin only, so you can read what runs on your Mac. It is updated with each release.

The folder `plugin` is the package for Claude Code. The folder `codex-plugin` is the package for Codex.

Copyright 2026 Doorway.cloud. All rights reserved.

You may install the plugin and use it as this page describes. You may copy the two identity helper files, `plugin/skills/deploy-steps/doorway-identity.mjs` and `plugin/skills/deploy-steps/doorway_identity.py`, into your own apps, change them there, and share those apps. They come as they are, with no warranty. Everything else in this repository stays "All rights reserved".
