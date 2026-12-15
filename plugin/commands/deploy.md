---
description: Deploy this project to KottonCloud (sign in, plan, approve, create the app, deploy over SSH)
argument-hint: "[app name]"
disable-model-invocation: true
---

<!-- cli-plugin/plugin/commands/deploy.md -->

Deploy this project with KottonCloud by loading the kottoncloud:deploy-steps skill and following its procedure exactly, starting with the workspace check before sign-in. Use the KottonCloud tools; never read .env files, print environment variables or ask for key values. Until the owner's explicit yes, create nothing, and make or change no file or folder, in the project or anywhere else. App name, if given: $ARGUMENTS
