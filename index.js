require('dotenv').config();
const {
  Client, GatewayIntentBits, Events,
  SlashCommandBuilder, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SectionBuilder,
  SeparatorBuilder, SeparatorSpacingSize,
  ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle,
  ActionRowBuilder
} = require('discord.js');
const { attachVrBot } = require('discord-vr-status/bot');
const { VrStatus } = require('discord-vr-status');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// ========== Config ==========
const OWNER_ID = process.env.OWNER_ID;
const LOGIN_URL_TTL_MS = 10 * 60 * 1000;
const START_TIME = Date.now();

// ========== Database ==========
const db = new Database('./vr_auth.db');
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS vr_auth (
    discord_user_id TEXT PRIMARY KEY,
    authorized INTEGER DEFAULT 0,
    auth_file_path TEXT,
    updated_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS vr_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    discord_user_id TEXT,
    event TEXT,
    detail TEXT,
    created_at INTEGER
  );
`);

const stmtGetAuth = db.prepare('SELECT * FROM vr_auth WHERE discord_user_id = ?');
const stmtUpsertAuth = db.prepare(`
  INSERT INTO vr_auth (discord_user_id, authorized, auth_file_path, updated_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(discord_user_id) DO UPDATE SET
    authorized = excluded.authorized,
    auth_file_path = excluded.auth_file_path,
    updated_at = excluded.updated_at
`);
const stmtGetAllAuthorized = db.prepare('SELECT * FROM vr_auth WHERE authorized = 1');
const stmtCountAuthorized = db.prepare('SELECT COUNT(*) AS cnt FROM vr_auth WHERE authorized = 1');
const stmtSetUnauthorized = db.prepare(
  'UPDATE vr_auth SET authorized = 0, updated_at = ? WHERE discord_user_id = ?'
);
const stmtInsertEvent = db.prepare(
  'INSERT INTO vr_events (discord_user_id, event, detail, created_at) VALUES (?, ?, ?, ?)'
);
const stmtRecentEvents = db.prepare(
  'SELECT * FROM vr_events ORDER BY id DESC LIMIT 10'
);

const AUTH_DIR = path.join(__dirname, 'auth');
if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

// ========== State ==========
let vrBotHandle = null;
let reconnectCount = 0;
const activeAccountSessions = new Map();
const pendingLogins = new Map();

function logEvent(userId, event, detail = '') {
  try {
    stmtInsertEvent.run(userId || 'SYSTEM', event, detail, Date.now());
  } catch (err) {
    console.error('[DB] Failed to log event:', err.message);
  }
}

function getAccountVr(userId) {
  if (activeAccountSessions.has(userId)) return activeAccountSessions.get(userId);
  const authFile = path.join(AUTH_DIR, `${userId}.json`);
  const vr = new VrStatus({ authFile });
  activeAccountSessions.set(userId, vr);
  return vr;
}

function isOwner(userId) {
  return Boolean(OWNER_ID) && userId === OWNER_ID;
}

function isPendingExpired(userId) {
  const p = pendingLogins.get(userId);
  if (!p) return true;
  return Date.now() - p.createdAt > LOGIN_URL_TTL_MS;
}

function formatUptime(ms) {
  const sec = Math.floor(ms / 1000);
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${d}d ${h}h ${m}m ${s}s`;
}

// ========== Components V2 Panels ==========
function buildVrPanel(viewerId, targetUserId, accountAuthorized) {
  const isOwnerViewer = isOwner(viewerId);

  const container = new ContainerBuilder()
    .setAccentColor(accountAuthorized || (isOwnerViewer && vrBotHandle) ? 0x00FF00 : 0xFFAA00)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('## 🥽 VR Status Setup')
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );

  if (isOwnerViewer) {
    const botLive = !!vrBotHandle;
    const botStatusText = botLive
      ? '🟢 **Bot VR Badge: LIVE** — Companion session is active'
      : '🔴 **Bot VR Badge: OFFLINE** — Companion session is stopped';

    const botToggleBtn = new ButtonBuilder()
      .setCustomId(`vr_bot_toggle:${viewerId}`)
      .setLabel(botLive ? 'Stop Bot VR' : 'Connect Bot VR')
      .setStyle(botLive ? ButtonStyle.Danger : ButtonStyle.Success);

    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent('### 🤖 Bot VR Badge\n' + botStatusText)
      )
      .addActionRowComponents(
        new ActionRowBuilder().addComponents(botToggleBtn)
      )
      .addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
  }

  const accountStatusText = accountAuthorized
    ? '✅ **Account VR: Connected** — Click button again to disconnect (no URL needed)'
    : '⏳ **Account VR: Disconnected** — Click Connect to generate Meta authorization link';

  const accountConnectBtn = new ButtonBuilder()
    .setCustomId(`vr_account_toggle:${targetUserId}`)
    .setLabel(accountAuthorized ? 'Disconnect Account' : 'Connect Account')
    .setStyle(accountAuthorized ? ButtonStyle.Danger : ButtonStyle.Primary);

  container
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent('### 👤 Account VR Session\n' + accountStatusText)
        )
        .setButtonAccessory(accountConnectBtn)
    );

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
  };
}

function buildOwnerPanel() {
  const uptime = formatUptime(Date.now() - START_TIME);
  const totalAuthorized = stmtCountAuthorized.get().cnt;
  const activeSessions = activeAccountSessions.size;
  const botState = vrBotHandle ? '🟢 LIVE' : '🔴 OFFLINE';

  const events = stmtRecentEvents.all();
  const eventsText = events.length
    ? events.map(e => {
        const t = new Date(e.created_at).toISOString().replace('T', ' ').slice(0, 19);
        return `• \`${t}\` **${e.event}** (${e.discord_user_id}) ${e.detail ? '- ' + e.detail : ''}`;
      }).join('\n')
    : '_No events yet._';

  const refreshBtn = new ButtonBuilder()
    .setCustomId(`panel_refresh:${OWNER_ID}`)
    .setLabel('Refresh')
    .setStyle(ButtonStyle.Secondary);

  const botToggleBtn = new ButtonBuilder()
    .setCustomId(`vr_bot_toggle:${OWNER_ID}`)
    .setLabel(vrBotHandle ? 'Stop Bot VR' : 'Connect Bot VR')
    .setStyle(vrBotHandle ? ButtonStyle.Danger : ButtonStyle.Success);

  const container = new ContainerBuilder()
    .setAccentColor(0x5865F2)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('## 🛠️ Owner VR Panel')
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Uptime:** ${uptime}\n` +
        `**Total authorized users:** ${totalAuthorized}\n` +
        `**Active sessions:** ${activeSessions}\n` +
        `**Bot VR state:** ${botState}\n` +
        `**Reconnect count:** ${reconnectCount}`
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('### 📜 Recent VR Events\n' + eventsText)
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(refreshBtn, botToggleBtn)
    );

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
  };
}

// ========== Client ==========
const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

// ========== Startup ==========
client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);

  try {
    vrBotHandle = await attachVrBot(client);
    console.log('[VR Bot] Companion attached at startup.');
    logEvent('SYSTEM', 'bot_start', 'Companion attached at startup');
  } catch (err) {
    console.error('[VR Bot] Startup attach failed:', err.message);
    logEvent('SYSTEM', 'bot_error', err.message);
  }

  const rows = stmtGetAllAuthorized.all();
  for (const row of rows) {
    try {
      const vr = getAccountVr(row.discord_user_id);
      vr.on('error', (err) => {
        console.error(`[VR Account ${row.discord_user_id}]`, err.message);
        logEvent(row.discord_user_id, 'error', err.message);
        if (err.message.includes('invalid_grant')) {
          stmtSetUnauthorized.run(Date.now(), row.discord_user_id);
          activeAccountSessions.delete(row.discord_user_id);
        }
      });
      await vr.start();
      console.log(`[VR Account] Resumed for ${row.discord_user_id}`);
      logEvent(row.discord_user_id, 'startup_resume', 'Session resumed');
    } catch (err) {
      console.error(`[VR Account] Resume failed for ${row.discord_user_id}:`, err.message);
      logEvent(row.discord_user_id, 'resume_failed', err.message);
    }
  }

  const commands = [
    new SlashCommandBuilder().setName('vr-setup').setDescription('Show the VR status panel'),
    new SlashCommandBuilder().setName('how-to-connect').setDescription('How to connect Meta VR'),
    new SlashCommandBuilder().setName('help').setDescription('List commands'),
    new SlashCommandBuilder().setName('ping').setDescription('Check bot latency, database, and VR user count'),
    new SlashCommandBuilder().setName('panel').setDescription('Owner panel: stats and recent VR logs')
  ];

  await c.application.commands.set(commands);
  console.log('Slash commands registered.');

  setInterval(async () => {
    if (!vrBotHandle) {
      try {
        vrBotHandle = await attachVrBot(client);
        reconnectCount++;
        console.log('[Watchdog] Bot VR companion re-attached.');
        logEvent('SYSTEM', 'reconnect', 'Watchdog re-attached bot companion');
      } catch (err) {
        console.error('[Watchdog] Re-attach failed:', err.message);
      }
    }
  }, 60_000);

  setInterval(() => {
    for (const [userId, vr] of activeAccountSessions) {
      try {
        const s = vr.status();
        if (s.session && s.session !== 'active') {
          stmtSetUnauthorized.run(Date.now(), userId);
          logEvent(userId, 'session_dead', `Status: ${s.session}`);
        }
      } catch {}
    }
  }, 120_000);
});

// ========== Interactions ==========
client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isChatInputCommand()) {
    if (interaction.commandName === 'vr-setup') {
      const row = stmtGetAuth.get(interaction.user.id);
      const authorized = row?.authorized === 1 && activeAccountSessions.has(interaction.user.id);
      return interaction.reply(
        buildVrPanel(interaction.user.id, interaction.user.id, authorized)
      );
    }

    if (interaction.commandName === 'how-to-connect') {
      return interaction.reply({
        content:
          '## 🥽 How to Connect\n\n' +
          '**Account VR Session (everyone):**\n' +
          '1. Run `/vr-setup` and click **Connect Account**.\n' +
          '2. Open the Meta authorization link in your browser and approve it.\n' +
          '3. Copy the full `oculus.com` redirect URL from your address bar.\n' +
          '4. Click **Paste Redirect URL** and paste it.\n\n' +
          '**Once connected:**\n' +
          '- Clicking the button again **disconnects** your account immediately (no URL needed).\n' +
          '- Only if your session expired or you re-authorize will a new URL be generated.\n\n' +
          '**Bot VR Badge (Owner only):**\n' +
          'The bot owner can toggle the bot\'s own VR badge in `/vr-setup`.',
        ephemeral: true
      });
    }

    if (interaction.commandName === 'help') {
      return interaction.reply({
        content:
          '## 📖 Commands\n' +
          '`/vr-setup` — VR panel\n' +
          '`/how-to-connect` — Guide\n' +
          '`/help` — Help\n' +
          '`/ping` — Check latency, database, and VR user count\n' +
          '`/panel` — Owner panel (stats & recent events)',
        ephemeral: true
      });
    }

    if (interaction.commandName === 'ping') {
      const wsPing = client.ws.ping;
      const dbStart = process.hrtime.bigint();
      stmtCountAuthorized.get();
      const dbEnd = process.hrtime.bigint();
      const dbMs = Number(dbEnd - dbStart) / 1_000_000;

      const dbCount = stmtCountAuthorized.get().cnt;
      const activeCount = activeAccountSessions.size;
      const botLive = vrBotHandle ? 1 : 0;
      const totalVrUsers = dbCount + botLive;

      return interaction.reply({
        content:
          `## 🏓 Pong!\n\n` +
          `**Latency:** ${wsPing} ms\n` +
          `**Database:** ${dbMs.toFixed(3)} ms\n` +
          `**Shard (people using VR status not server):** ${totalVrUsers} ` +
          `(Authorized: ${dbCount}, Active sessions: ${activeCount}, Bot VR: ${botLive ? 'ON' : 'OFF'})`,
        ephemeral: true
      });
    }

    if (interaction.commandName === 'panel') {
      if (!isOwner(interaction.user.id)) {
        return interaction.reply({ content: '❌ Only the bot owner can use this panel.', ephemeral: true });
      }
      return interaction.reply(buildOwnerPanel());
    }
  }

  if (interaction.isButton()) {
    const [action, targetUserId] = interaction.customId.split(':');

    if (targetUserId !== interaction.user.id) {
      return interaction.reply({ content: 'This panel is not yours.', ephemeral: true });
    }

    if (action === 'panel_refresh') {
      if (!isOwner(interaction.user.id)) {
        return interaction.reply({ content: '❌ Owner only.', ephemeral: true });
      }
      return interaction.update(buildOwnerPanel());
    }

    if (action === 'vr_bot_toggle') {
      if (!isOwner(interaction.user.id)) {
        return interaction.reply({ content: '❌ Only the bot owner can control the Bot VR badge.', ephemeral: true });
      }
      try {
        if (vrBotHandle) {
          await vrBotHandle.stop();
          vrBotHandle = null;
          console.log('[VR Bot] Stopped via button.');
          logEvent(interaction.user.id, 'bot_toggle', 'Stopped');
        } else {
          vrBotHandle = await attachVrBot(client);
          console.log('[VR Bot] Started via button.');
          logEvent(interaction.user.id, 'bot_toggle', 'Started');
        }
        const row = stmtGetAuth.get(interaction.user.id);
        const authorized = row?.authorized === 1 && activeAccountSessions.has(interaction.user.id);
        return interaction.update(
          action === 'vr_bot_toggle' && interaction.message?.components?.[0]?.components?.length > 4
            ? buildOwnerPanel()
            : buildVrPanel(interaction.user.id, interaction.user.id, authorized)
        );
      } catch (err) {
        console.error('[VR Bot] Toggle failed:', err.message);
        return interaction.reply({ content: `❌ Toggle failed: ${err.message}`, ephemeral: true });
      }
    }

    if (action === 'vr_account_toggle') {
      const row = stmtGetAuth.get(interaction.user.id);
      const live = row?.authorized === 1 && activeAccountSessions.has(interaction.user.id);

      if (live) {
        const vr = activeAccountSessions.get(interaction.user.id);
        if (vr) {
          try { await vr.stop(); } catch {}
          activeAccountSessions.delete(interaction.user.id);
        }
        stmtSetUnauthorized.run(Date.now(), interaction.user.id);
        logEvent(interaction.user.id, 'account_disconnect', 'Manual disconnect');
        return interaction.update(buildVrPanel(interaction.user.id, interaction.user.id, false));
      }

      try {
        const vr = getAccountVr(interaction.user.id);
        const loginInfo = await vr.createLoginUrl();
        const authUrl = loginInfo.url || loginInfo;

        pendingLogins.set(interaction.user.id, {
          verifier: loginInfo.verifier,
          state: loginInfo.state,
          createdAt: Date.now()
        });

        const pasteBtn = new ButtonBuilder()
          .setCustomId(`vr_paste_url:${interaction.user.id}`)
          .setLabel('Paste Redirect URL')
          .setStyle(ButtonStyle.Primary);

        await interaction.reply({
          content:
            `Open this link in your browser to authorize:\n${authUrl}\n\n` +
            `After approving, copy the **full oculus.com redirect URL** from your address bar, then click the button below.`,
          ephemeral: true,
          components: [new ActionRowBuilder().addComponents(pasteBtn)]
        });
      } catch (err) {
        console.error('[VR Account] URL generation failed:', err.message);
        await interaction.reply({ content: `❌ Failed to generate link: ${err.message}`, ephemeral: true });
      }
      return;
    }

    if (action === 'vr_paste_url') {
      if (isPendingExpired(interaction.user.id)) {
        return interaction.reply({
          content: '⏰ The authorization link has expired. Click **Connect Account** again to generate a new one.',
          ephemeral: true
        });
      }

      const modal = new ModalBuilder()
        .setCustomId(`vr_modal:${interaction.user.id}`)
        .setTitle('Paste Redirect URL');

      const urlInput = new TextInputBuilder()
        .setCustomId('redirect_url')
        .setLabel('Full oculus.com redirect URL')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setPlaceholder('https://oculus.com/oauth_account_linking/...');

      modal.addComponents(new ActionRowBuilder().addComponents(urlInput));
      return interaction.showModal(modal);
    }
  }

  if (interaction.isModalSubmit()) {
    const [action, targetUserId] = interaction.customId.split(':');
    if (action !== 'vr_modal' || targetUserId !== interaction.user.id) return;

    if (isPendingExpired(interaction.user.id)) {
      return interaction.reply({
        content: '⏰ The authorization link has expired. Click **Connect Account** again.',
        ephemeral: true
      });
    }

    const redirectUrl = interaction.fields.getTextInputValue('redirect_url').trim();
    if (!redirectUrl.includes('oculus.com')) {
      return interaction.reply({ content: 'Invalid URL.', ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });

    try {
      const vr = getAccountVr(interaction.user.id);
      const pending = pendingLogins.get(interaction.user.id);

      if (pending && typeof vr.completeLogin === 'function') {
        await vr.completeLogin({ redirectUrl, verifier: pending.verifier, state: pending.state });
      } else {
        await vr.login({ readRedirectUrl: async () => redirectUrl, timeoutMs: 30000 });
      }

      pendingLogins.delete(interaction.user.id);

      vr.on('error', (err) => {
        console.error(`[VR Account ${interaction.user.id}]`, err.message);
        logEvent(interaction.user.id, 'error', err.message);
        if (err.message.includes('invalid_grant')) {
          stmtSetUnauthorized.run(Date.now(), interaction.user.id);
          activeAccountSessions.delete(interaction.user.id);
        }
      });

      await vr.start();

      const authFile = path.join(AUTH_DIR, `${interaction.user.id}.json`);
      stmtUpsertAuth.run(interaction.user.id, 1, authFile, Date.now());
      logEvent(interaction.user.id, 'account_connect', 'Authorized via OAuth');

      await interaction.editReply({ content: '✅ Account authorization successful! VR session is now active.' });
      if (interaction.message) {
        await interaction.message.edit(
          buildVrPanel(interaction.user.id, interaction.user.id, true)
        ).catch(() => {});
      }
    } catch (err) {
      console.error('[VR Account] Login failed:', err);
      logEvent(interaction.user.id, 'login_failed', err.message);
      await interaction.editReply({ content: `❌ Authorization failed: ${err.message}` });
    }
  }
});

// ========== Shutdown ==========
async function shutdown() {
  if (vrBotHandle) { try { await vrBotHandle.stop(); } catch {} }
  for (const [, vr] of activeAccountSessions) { try { await vr.stop(); } catch {} }
  try { db.close(); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(process.env.DISCORD_BOT_TOKEN);