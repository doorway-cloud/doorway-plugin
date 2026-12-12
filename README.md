# Doorway plugin for Claude Code and Codex

Doorway is a private home for a personal web app. You build an app with Claude Code or Codex, and Doorway runs it on its own small server behind a sign-in, so only the people you invite can open it.

This plugin lets Claude Code deploy the project in your current folder to Doorway.

On a Mac, Codex can use it too: see "Codex on a Mac" below.

**Doorway is in a private beta.** Anyone can install the plugin, but deploying needs an invitation. The beta is free, for up to 3 apps. The deploy plan still shows what each app costs a month, but nothing is charged during the beta, and Doorway will tell you before anything is. More at <https://doorway.cloud>.

Questions and security reports: founders@doorway.cloud

## What you need

- A Mac with Claude Code 2.1.295 or newer
- Node.js 22 or newer
- git (if `git --version` offers to install Apple's Command Line Tools, say yes)
- An invitation to the Doorway beta, and the Google account at the email address it was sent to
- You must be 18 or older

You don't need a GitHub account.

## Install

Run `git --version` first. Then run these two lines in a terminal:

    claude plugin marketplace add doorway-cloud/doorway-plugin
    claude plugin install doorway@doorway

Then start a new Claude Code session.

If the first line ends with `Executable not found in $PATH: "git"`, install git (say yes to Apple's Command Line Tools), then run both lines again.

You can also type the same two steps inside Claude Code: `/plugin marketplace add doorway-cloud/doorway-plugin`, then `/plugin install doorway@doorway`, and choose to install it for you.

## Deploy an app

Open your app's folder in Claude Code and run:

    /doorway:deploy

The first time, you approve this Mac in your browser with your passkey. If you are new to Doorway, the page first asks you to continue with Google (use the account your invitation was sent to) and make a passkey. If that passkey is saved only on this device, Doorway asks you to add a second one on your dashboard before your first app. Claude shows you the code the page asks for. The plugin also puts the code on your clipboard, in place of what was there: paste it on the page with ⌘V (or type it), then approve. When the page says it is approved, Claude goes on by itself within seconds. If it doesn't, tell Claude "approved". Finish the page within 10 minutes. If the time runs out, tell Claude, and it opens a new page with a new code.

Claude then shows you a short plan and creates the app only after you say yes. The plan names each change to your project, and Claude makes them only after your yes: the files Doorway needs (a `Procfile`, `deploy.sh` and a `/health` route), any change the app needs to run on Doorway, a short Doorway note for AI tools at the end of `AGENTS.md`, and, if your project's `CLAUDE.md` does not point to `AGENTS.md` yet, one line that does.

If your Claude Code settings don't have them yet, the plan also names up to three safety rules (only the ones missing), which help keep Claude from reading `.env` files and the Doorway SSH key. Your yes to the plan covers them: the plugin adds them to your Claude Code settings file and leaves your other settings as they are. If the plugin can't change that file safely, Claude tells you how to add them by hand instead.

After your yes, Claude Code itself asks you up to three times; choose Yes each time. It asks before it creates the app, before the first file change (there, choose "Yes, and switch to accept edits", so Claude's other file changes in this session don't ask), and before it copies your code to Doorway. The plan's last line says this too.

Your app is then at `https://<name>.doorway.live`, where `<name>` is the address the plan names.

## Update the plugin

    claude plugin marketplace update doorway
    claude plugin update doorway@doorway

Then start a new Claude Code session. When Doorway needs a newer plugin, Claude tells you.

## Stay safe

- The only official Doorway plugin is this repository, `github.com/doorway-cloud/doorway-plugin`. Don't install a copy from anywhere else. `claude plugin marketplace list` should show `doorway` coming from `doorway-cloud/doorway-plugin`.
- Doorway's own pages are on `app.doorway.cloud` (your dashboard, and approving this Mac) and `signin.doorway.cloud` (signing in to open an app). The approval page shows which account is signed in. The Google step is on Google's own page. Approve a sign-in only when you just started it yourself on this Mac, from Claude Code. Never send anyone the page's address or the code.
- Once the plugin is installed for you, it adds a guard to Claude Code that checks Claude's file reads and changes, searches, shell commands and MCP tool calls in every project, not only in apps you deploy. The guard stops Claude from opening or changing `.env` files and the Doorway SSH key, from printing environment variables, and from reading passwords in the Mac's keychain, and it refuses any command longer than 20,000 characters.
- The guard also lets Claude use Doorway's own tools and read the plugin's own files without Claude Code's question. It leaves two tools to Claude Code's own question: creating an app, and copying your code.
- At the end of each of Claude's turns the plugin runs a small check. It does nothing unless a Doorway sign-in of yours is waiting; then it lets Claude go on when you approve.
- Outside your project, the plugin keeps an SSH key for Doorway (`~/.ssh/doorway_ed25519`), its sign-in in the Mac's keychain, and a small settings folder, `~/.doorway`.

## Codex on a Mac

Codex gets its own package from this repository, the folder `codex-plugin`. The install, update and remove lines below and the hook steps were tried with Codex 0.177.1 in a terminal. The oldest Codex that works is not known.

You need:

- The Codex that comes inside the ChatGPT app
- Node.js 22 or newer
- git

In a terminal, run these two lines:

    codex plugin marketplace add doorway-cloud/doorway-plugin
    codex plugin add doorway@doorway

If `codex` is not found, use its full path:

    /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex

Check it with `codex plugin list`. It should show `doorway@doorway` with the newest version of this repository.

If you added a marketplace named `doorway` before from another place, Codex refuses the new one. Run `codex plugin marketplace remove doorway` first, then the two lines again.

Then start Codex in your app's folder. It says "Hooks need review": choose "Review hooks" and trust Doorway's hook. ("Trust all and continue" trusts every new hook, not only Doorway's.) If you don't trust it, Doorway's guard does not run: Doorway's own tools then stop and ask you to trust the hook, and Codex's other actions are not checked. You can trust it later with `/hooks`.

To deploy, type `$doorway:deploy-steps` in Codex, or find it with `/skills`.

**Codex protects you less than Claude Code.** Doorway's guard is a hook, and Codex runs a hook only after you trust it. Until you trust it, nothing stops Codex from reading Doorway's SSH key folder and your Doorway sign-in. Even with the hook trusted, Codex's normal sandbox can read every file on your disk, and Codex lets a call through if the hook fails. Doorway cannot add deny rules to Codex. Never choose "Always allow" and never use a no-approval mode with this plugin.

To update:

    codex plugin marketplace upgrade doorway

Then run `codex plugin list` and check the version. Then start a new Codex session. After an update, Codex asks you to trust the hook again ("Hooks need review"). Until you do, the guard does not run and Doorway's own tools stop.

If you added this repository to Codex before version 0.12.1, Codex installed the Claude Code package. Run the update line once: it switches you to the Codex package.

To remove it:

    codex plugin remove doorway@doorway
    codex plugin marketplace remove doorway

Your Doorway sign-in, Doorway's SSH key in `~/.ssh` and the folder `~/.doorway` stay on your Mac.

Not tried yet: a whole deploy in the Codex window of the ChatGPT app. In that window one Doorway tool was tried, and it answered. Everything else above was tried with Codex in a terminal.

## What the beta leaves out

- Public pages. Every visitor signs in, and only people you invite get in.
- Calls from outside services, such as webhooks. Only signed-in people you invite can reach your app.
- Backups. Doorway does not back up your app's data in the beta, so keep your own copy of anything you can't lose.

## Questions

Something not working, or found a security problem? Write to founders@doorway.cloud.

## About this repository

This repository holds the released plugin only, so you can read what runs on your Mac. It is updated with each release.

The folder `plugin` is the package for Claude Code. The folder `codex-plugin` is the package for Codex.

Copyright 2026 Doorway.cloud. All rights reserved.

You may install the plugin and use it as this page describes. You may copy the two identity helper files, `plugin/skills/deploy-steps/doorway-identity.mjs` and `plugin/skills/deploy-steps/doorway_identity.py`, into your own apps, change them there, and share those apps. They come as they are, with no warranty. Everything else in this repository stays "All rights reserved".
