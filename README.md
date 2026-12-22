# Discord VR Status Bot

<p align="center">
  <a href="https://discord.com/users/958675374223532062">
    <img src="https://cdn.discordapp.com/avatars/958675374223532062/avatar.png?size=128" alt="Owner Profile" width="96" height="96" style="border-radius: 50%;" />
  </a>
</p>

<p align="center">
  <a href="https://discord.com/users/958675374223532062">
    <img src="https://img.shields.io/badge/Owner-Hirotaka-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Owner" />
  </a>
  <img src="https://img.shields.io/badge/Node.js-22.4+-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white" alt="SQLite" />
  <img src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" alt="MIT License" />
</p>

A Discord bot built with `discord.js` v14 and `discord-vr-status` that displays the VR headset badge on the bot account and lets users connect their own Discord accounts via Meta OAuth. Includes Components V2 panels, SQLite persistence, owner-only controls, and monitoring commands.

> [!IMPORTANT]
> The VR indicator is an undocumented Discord feature. The bot path can be changed or ignored
> by Discord at any time. Nothing here is affiliated with Discord or Meta.

## Features

- **Bot VR Badge** — Displays the VR indicator on the bot itself via a silent companion Gateway session.
- **Account VR Session** — Connect your own account via Meta OAuth (`oculus.com` redirect URL flow).
- **Smart Toggle** — Clicking **Connect** while already connected disconnects directly without generating a new URL.
- **Components V2 UI** — Modern Discord panels with buttons and modals.
- **SQLite Database** — Persists authorization state and logs VR events.
- **Owner Panel (`/panel`)** — Uptime, authorized users, active sessions, bot VR state, reconnect count, and recent logs.
- **Health & Watchdog** — Auto-reconnects the bot companion and checks account session health.
- **Compliant** — No selfbot, no user-token/email-password login, no privileged message intents.

## Commands

| Command | Description | Access |
|---|---|---|
| `/vr-setup` | Open the VR status panel (Bot + Account sections) | Everyone |
| `/how-to-connect` | Step-by-step Meta VR connection guide | Everyone |
| `/help` | List available commands | Everyone |
| `/ping` | Latency, database speed, and VR user count | Everyone |
| `/panel` | Owner stats and recent VR event logs | Owner only |

### Panel Buttons

- **Connect / Disconnect Account** — Toggles your personal Account VR session.
- **Connect Bot VR / Stop Bot VR** — Toggles the bot's own VR badge (owner only).
- **Paste Redirect URL** — Opens a modal to paste the `oculus.com` redirect URL after authorizing.
- **Refresh** — Refreshes the owner panel.

## Requirements

- **Node.js** >= 22.4.0
- **Dependencies**:
  - `discord.js` ^14.19.0
  - `discord-vr-status` (`github:motaz-darawsha/discord-vr-status#v1.1.1`)
  - `better-sqlite3` ^12.4.5
  - `dotenv` ^16.4.0

## Installation

```bash
git clone <your-repo-url>
cd discord-vr-status-bot
npm install