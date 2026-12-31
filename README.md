<p align="center">
  <img src="src/ui/wim.svg" width="88" height="88" alt="">
</p>
<h1 align="center">wim</h1>
<p align="center"><strong>A shared project chat for your coding agents.</strong></p>
<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#supported-agents">Supported agents</a> ·
  <a href="#phone-access">Phone access</a> ·
  <a href="#development">Development</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

Ask Antigravity to plan a change, hand it to Codex with an `@` mention, and review the diff alongside the conversation. wim runs on macOS and Linux with the coding tools you already use.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/wim-handoff-dark.png">
  <img src="docs/images/wim-handoff.png" alt="Antigravity suggests how to format a note preview. Codex implements the change and reports four passing tests. The Git diff is open on the right.">
</picture>

<sub>Example project with simulated agent replies and a real Git diff. The app interface is currently in Simplified Chinese.</sub>

## Quickstart

> **Database format change.** This version opens only v10 databases. There is no automatic migration. Quit wim and back up the full user data directory, including `rooms.sqlite` and its WAL and SHM files. Use a separate empty profile to try this version. To roll back, quit the new app and open the original profile with the old version.

You'll need Git, Node.js 24.15 or later in the 24.x line, and pnpm 11.25.0. Install and sign in to at least one [supported agent](#supported-agents) on your computer.

```sh
git clone https://github.com/RobotSe7en/wim.git
cd wim
pnpm install --frozen-lockfile
pnpm start
```

1. Open a folder or Git repository with **⌘ O** on macOS or **Ctrl O** on Linux.
2. Check the agent below the message box. If yours is missing, open **Settings → Providers** (设置 → 供应商) and rescan or choose its executable.
3. Try *“Where does this project handle keyboard shortcuts? Show me the relevant files before making changes.”* Open a file from the reply to read it alongside the chat.

One agent is enough to get started. To bring in a second opinion, type `@` and **choose a member from the picker**. Pasting a name or quoting someone won't send them a message.

## Working with a team

- **Choose the recipients.** A group message goes to the project lead. Selecting one or more members in the `@` picker sends your message directly to them. Ask the lead for a summary when you need one.
- **Compare independent answers.** Multiple recipients start in separate read-only sessions by default. A failed review keeps the batch sealed until you retry or skip it. Choose **允许修改** on desktop to let the recipients edit the project. Writes to a shared workspace run in sequence.
- **Pin the constraints.** Open **置顶笔记** in the sidebar. Only the desktop user can edit the protected section. The lead and authorized assistants can maintain the body. On the phone the note is read-only.
- **Answer a question.** When an agent asks for input, choose an option or type a message to that agent in the same chat. Both continue the current session. Agents without an interactive prompt ask in the conversation. A page reload restores a pending prompt while the agent is running. Restarting wim ends the prompt.
- **Follow up.** A lead can request replies from several members. Once those answers arrive, the lead resumes automatically. Stopping a waiting request also stops its dependent work. After a stopped or failed assistant turn, a follow-up or retry of the latest turn can resume the same provider session when the role and permissions still match.

Use **⌘ N** or **Ctrl N** to start fresh with the same team. An empty chat creates no history entry. Drafts stay in memory until you close the window. wim saves a new chat with its first message or when you explicitly create a group.

## Supported agents

| Agent | Integration | Setup |
| --- | --- | --- |
| Codex | App Server | `codex` |
| Antigravity, OpenCode, DeepSeek Harness, Grok Build | Agent Client Protocol (ACP) | `agy`, `opencode`, `dsh`, `grok` |
| Claude Code, GitHub Copilot | Provider SDKs | `claude`, `copilot` |
| Pi | RPC | `pi` |
| Other ACP agents | ACP v1 | Add the command and arguments in Providers |
| Ollama | Local model | Enter an installed model name in Providers |

wim scans for the listed executables at startup. [Roles](docs/images/wim-role.png) let you use the same installation for different jobs, each with its own instructions and conversation history. For example, create a developer and a reviewer from one Codex installation.

Ask an assistant to create or edit a standalone role without granting access to any project. You can change just the reasoning effort and keep the existing model, account and approval mode. Full access and Turbo require confirmation. Editing a role shared across projects requires delegation for all of them.

Select a role in the library or provider settings to edit it directly. You can save the name and instructions while the provider loads the available models and reasoning levels.

During group discussions, up to four members can review a project in parallel. The chat shows each member’s activity, step count, and elapsed time. Codex uses its read-only sandbox. Claude Code, GitHub Copilot, and Pi use restricted tools. ACP agents use sandbox-exec on macOS or Bubblewrap on Linux. When that protection is unavailable, ACP retains its original file permissions. wim asks it to avoid writes and gives it exclusive use of the directory. This fallback cannot enforce read-only access.

Session resumption, approval controls, and delegation depend on the provider and version. Pi supports direct messages. The Ollama integration offers conversation tools for compatible models and has no repository access tools.

## Phone access

Open **Settings → Phone connection** (设置 → 手机连接) and select one project chat. The desktop serves a web app directly to your phone. You'll need a reachable HTTPS address, a certificate your phone trusts, and the matching private key on the desktop.

Scan the QR code, compare the six digits on both screens, and approve pairing on the desktop. Keep wim running. You can follow progress, send a message, answer a permission request, or stop a run from the browser.

Member chats are opt-in. You can answer native questions on a phone for runs started with the same sharing scope. A paired device can start work that changes files or incurs model charges. Stop sharing to revoke access.

## Data and permissions

- **Storage.** wim keeps chats, roles, and execution records in `rooms.sqlite` under the app's user data directory. The database has no application-level encryption. Your provider may retain its own history.
- **Chat access.** On desktop, project leads can look up messages across their project, including one-to-one chats. The built-in assistant (小维) can search all projects. Custom assistants can search only the projects you select. All assistants need explicit project selection to delegate work.
- **Agent access.** Providers may receive your prompts, quoted text, and files their tools read. Check the [approval settings](docs/images/wim-permissions-group.png) before starting work. Stopping a run leaves any file edits in place.

## Development

```sh
pnpm check
pnpm exec playwright-core install --only-shell chromium
pnpm smoke
pnpm mobile
```

`pnpm check` runs type checks, module boundary checks, tests, and a build. The smoke and mobile suites use isolated profiles and local protocol fixtures. They run without model calls. Mobile checks also require OpenSSL.

<details>
<summary>Desktop tests, icons, and packaging</summary>

Run `pnpm smoke:desktop` and `pnpm recover` on a dedicated test machine or in CI. Both open native windows. Set `WIM_APP` to test a packaged executable.

Edit [the source icon](src/ui/wim.svg) and run `pnpm icons` with headless Chromium installed. On macOS this also regenerates the app bundle icon.

Run `pnpm build` followed by `pnpm package` to create a local build in `release/`. Set `WIM_OUT` to choose a different directory. Local macOS builds use an ad hoc signature by default.

</details>

[Product guide (中文)](docs/product.md) · [Architecture and testing (中文)](docs/architecture.md) · [Provider icon credits](public/lobe-icons-LICENSE.txt)
