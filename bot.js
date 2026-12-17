// ═══════════════════════════════════════════════════════════════
//  TAZ LEAKS BOT — bot.js  (tout-en-un, aucun fichier externe requis)
//  node bot.js  /  Procfile: worker: node bot.js
// ═══════════════════════════════════════════════════════════════
'use strict';
require('dotenv').config();

const {
  Client, GatewayIntentBits, Collection, REST, Routes,
  SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits,
  ChannelType, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const axios   = require('axios');
const cron    = require('node-cron');
const Database = require('better-sqlite3');
const path    = require('path');

// ───────────────────────────────────────────────────────────────
// DATABASE
// ───────────────────────────────────────────────────────────────
const db = new Database(path.join(__dirname, 'wenzy.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    discord_id      TEXT PRIMARY KEY,
    coins           INTEGER DEFAULT 0,
    vocal_minutes   INTEGER DEFAULT 0,
    report_count    INTEGER DEFAULT 0,
    created_at      INTEGER DEFAULT (strftime('%s','now'))
  );
  CREATE TABLE IF NOT EXISTS reports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id TEXT NOT NULL,
    reported_id TEXT NOT NULL,
    reason      TEXT,
    status      TEXT DEFAULT 'open',
    created_at  INTEGER DEFAULT (strftime('%s','now'))
  );
  CREATE TABLE IF NOT EXISTS vocal_sessions (
    discord_id TEXT PRIMARY KEY,
    joined_at  INTEGER
  );
  CREATE TABLE IF NOT EXISTS youtube_last (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    video_id   TEXT,
    checked_at INTEGER
  );
  INSERT OR IGNORE INTO youtube_last (id, checked_at) VALUES (1, 0);
  CREATE TABLE IF NOT EXISTS ticket_config (
    guild_id      TEXT PRIMARY KEY,
    staff_role_id TEXT NOT NULL,
    category_id   TEXT
  );
  CREATE TABLE IF NOT EXISTS tickets (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    status     TEXT DEFAULT 'open',
    created_at INTEGER DEFAULT (strftime('%s','now'))
  );
`);

// ───────────────────────────────────────────────────────────────
// COLORS + EMBEDS
// ───────────────────────────────────────────────────────────────
const COLORS = {
  primary: 0x7B2FBE, success: 0x2ECC71, warning: 0xF39C12,
  danger:  0xE74C3C, info:    0x3498DB, gold:    0xF1C40F, dark: 0x2C2F33,
};

function profileEmbed(user, target) {
  return new EmbedBuilder()
    .setColor(COLORS.primary)
    .setTitle(`👤 ${target.username}`)
    .setThumbnail(target.displayAvatarURL())
    .addFields(
      { name: '🚨 Reports', value: `**${user.report_count}**`, inline: true },
      { name: '🪙 Pièces',  value: `**${user.coins}**`, inline: true },
      { name: '⏱️ Vocal',   value: `**${user.vocal_minutes} min**`, inline: true },
    ).setTimestamp();
}

// ───────────────────────────────────────────────────────────────
// SHOP ITEMS
// ───────────────────────────────────────────────────────────────
const SHOP_ITEMS = [
  { id: 'color_role',  label: '🎨 Rôle couleur custom', price: 500   },
  { id: 'vip_role',    label: '👑 Rôle VIP',             price: 1000  },
  { id: 'elite_badge', label: '🏆 Badge Elite',          price: 10000 },
];

// ───────────────────────────────────────────────────────────────
// COMMANDS
// ───────────────────────────────────────────────────────────────
const commands = [

  // ── /setup ticket ────────────────────────────────────────────
  {
    data: new SlashCommandBuilder()
      .setName('setup')
      .setDescription('🏗️ (Admin) Configuration du serveur')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addSubcommand(s => s.setName('ticket').setDescription('🎫 Poste le panneau de tickets')
        .addRoleOption(o => o.setName('staff').setDescription('Rôle staff qui voit et gère les tickets').setRequired(true))
        .addChannelOption(o => o.setName('salon').setDescription('Salon où poster le panneau (par défaut : ici)').addChannelTypes(ChannelType.GuildText))
        .addChannelOption(o => o.setName('categorie').setDescription('Catégorie où créer les tickets').addChannelTypes(ChannelType.GuildCategory))
      ),

    async execute(interaction) {
      await interaction.deferReply({ ephemeral: true });
      if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) return interaction.editReply('❌ Réservé aux admins.');
      const staff    = interaction.options.getRole('staff');
      const channel  = interaction.options.getChannel('salon') ?? interaction.channel;
      const category = interaction.options.getChannel('categorie');

      db.prepare(`INSERT INTO ticket_config (guild_id,staff_role_id,category_id) VALUES (?,?,?)
        ON CONFLICT(guild_id) DO UPDATE SET staff_role_id=excluded.staff_role_id,category_id=excluded.category_id`)
        .run(interaction.guild.id, staff.id, category?.id ?? null);

      await channel.send({
        embeds: [new EmbedBuilder()
          .setColor(COLORS.primary).setTitle('🎫 Support — TAZ LEAKS')
          .setDescription('Besoin d\'aide ou d\'une question ?\nClique sur le bouton ci-dessous pour ouvrir un ticket privé avec le staff.')
          .setFooter({ text: 'Un seul ticket ouvert à la fois par membre' })],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('ticket_open').setLabel('Ouvrir un ticket').setEmoji('🎫').setStyle(ButtonStyle.Primary)
        )],
      });
      await interaction.editReply(`✅ Panneau de tickets posté dans <#${channel.id}>.\nStaff : <@&${staff.id}>${category ? `\nCatégorie : **${category.name}**` : ''}`);
    },
  },

  // ── /profil ──────────────────────────────────────────────────
  {
    data: new SlashCommandBuilder()
      .setName('profil')
      .setDescription('👤 Affiche ton profil ou celui d\'un membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre à afficher').setRequired(false)),

    async execute(interaction) {
      await interaction.deferReply();
      const target = interaction.options.getUser('membre') ?? interaction.user;
      const user   = db.prepare('SELECT * FROM users WHERE discord_id = ?').get(target.id);
      if (!user) return interaction.editReply(`❌ <@${target.id}> n'a pas encore de profil.`);
      await interaction.editReply({ embeds: [profileEmbed(user, target)] });
    },
  },

  // ── /shop ────────────────────────────────────────────────────
  {
    data: new SlashCommandBuilder().setName('shop').setDescription('🏪 Boutique TAZ LEAKS'),

    async execute(interaction) {
      await interaction.deferReply({ ephemeral: true });
      const user  = db.prepare('SELECT * FROM users WHERE discord_id = ?').get(interaction.user.id);
      const coins = user?.coins ?? 0;
      const embed = new EmbedBuilder().setColor(COLORS.gold).setTitle('🏪 TAZ LEAKS SHOP').setDescription(`Solde : **${coins} 🪙**`)
        .addFields(SHOP_ITEMS.map(i => ({ name: i.label, value: `**${i.price} pièces** ${coins >= i.price ? '✅' : '❌'}`, inline: true })));
      const row = new ActionRowBuilder().addComponents(SHOP_ITEMS.map(i =>
        new ButtonBuilder().setCustomId(`shop_buy_${i.id}`).setLabel(i.label.replace(/^.+ /, '')).setStyle(coins >= i.price ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(coins < i.price)
      ));
      await interaction.editReply({ embeds: [embed], components: [row] });
    },
  },

  // ── /addcoins ────────────────────────────────────────────────
  {
    data: new SlashCommandBuilder()
      .setName('addcoins')
      .setDescription('🪙 (Admin) Ajouter des pièces à un membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true))
      .addIntegerOption(o => o.setName('quantite').setDescription('Quantité').setRequired(true)),

    async execute(interaction) {
      await interaction.deferReply({ ephemeral: true });
      if (!interaction.member.permissions.has('Administrator')) return interaction.editReply('❌ Réservé aux admins.');
      const target = interaction.options.getUser('membre');
      const amount = interaction.options.getInteger('quantite');
      db.prepare('INSERT OR IGNORE INTO users (discord_id) VALUES (?)').run(target.id);
      db.prepare('UPDATE users SET coins=coins+? WHERE discord_id=?').run(amount, target.id);
      await interaction.editReply(`✅ +${amount} 🪙 donnés à <@${target.id}>.`);
    },
  },

  // ── /leaderboard ─────────────────────────────────────────────
  {
    data: new SlashCommandBuilder().setName('leaderboard').setDescription('🏆 Classement des membres par pièces'),

    async execute(interaction) {
      await interaction.deferReply();
      const top = db.prepare(`SELECT discord_id,coins,vocal_minutes FROM users ORDER BY coins DESC LIMIT 10`).all();
      if (!top.length) return interaction.editReply('Aucun membre enregistré pour l\'instant.');
      const medals = ['🥇','🥈','🥉'];
      const lines  = top.map((u, i) => `${medals[i] ?? `**${i+1}.**`} <@${u.discord_id}> — **${u.coins}** 🪙 | ${u.vocal_minutes} min vocal`);
      await interaction.editReply({ embeds: [new EmbedBuilder().setColor(COLORS.gold).setTitle('🏆 Classement').setDescription(lines.join('\n')).setTimestamp()] });
    },
  },

  // ── /report ──────────────────────────────────────────────────
  {
    data: new SlashCommandBuilder()
      .setName('report')
      .setDescription('🚨 Reporter un scam ou comportement suspect')
      .addUserOption(o => o.setName('membre').setDescription('Membre à reporter').setRequired(true))
      .addStringOption(o => o.setName('raison').setDescription('Raison').setRequired(true)),

    async execute(interaction) {
      await interaction.deferReply({ ephemeral: true });
      const reported = interaction.options.getUser('membre');
      const reason   = interaction.options.getString('raison');
      db.prepare('INSERT OR IGNORE INTO users (discord_id) VALUES (?)').run(reported.id);
      db.prepare(`INSERT INTO reports (reporter_id,reported_id,reason) VALUES (?,?,?)`).run(interaction.user.id, reported.id, reason);
      db.prepare('UPDATE users SET report_count=report_count+1 WHERE discord_id=?').run(reported.id);
      const logsCh = interaction.guild.channels.cache.find(c => c.name.includes('logs'));
      if (logsCh) await logsCh.send({ embeds: [new EmbedBuilder().setColor(COLORS.danger).setTitle('🚨 Nouveau Report')
        .addFields(
          { name: 'Reporter', value: `<@${interaction.user.id}>`, inline: true },
          { name: 'Reporté',  value: `<@${reported.id}>`, inline: true },
          { name: 'Raison',   value: reason, inline: false },
        ).setTimestamp()] });
      await interaction.editReply(`✅ Report envoyé contre <@${reported.id}>.`);
    },
  },
];

// ───────────────────────────────────────────────────────────────
// BUTTON INTERACTIONS (tickets)
// ───────────────────────────────────────────────────────────────
async function handleButton(interaction) {
  const { customId, guild, user } = interaction;

  if (customId === 'ticket_open') {
    await interaction.deferReply({ ephemeral: true });
    const cfg = db.prepare('SELECT * FROM ticket_config WHERE guild_id = ?').get(guild.id);
    if (!cfg) return interaction.editReply('❌ Les tickets ne sont pas configurés. Un admin doit lancer `/setup ticket`.');

    const existing = db.prepare(`SELECT * FROM tickets WHERE guild_id=? AND user_id=? AND status='open'`).get(guild.id, user.id);
    if (existing) {
      if (guild.channels.cache.has(existing.channel_id)) {
        return interaction.editReply(`❌ Tu as déjà un ticket ouvert : <#${existing.channel_id}>`);
      }
      db.prepare(`UPDATE tickets SET status='closed' WHERE id=?`).run(existing.id);
    }

    const safeName = user.username.toLowerCase().replace(/[^a-z0-9]/g, '-').slice(0, 20) || 'membre';
    const channel = await guild.channels.create({
      name: `ticket-${safeName}`,
      type: ChannelType.GuildText,
      parent: cfg.category_id ?? null,
      topic: `Ticket de ${user.tag} (${user.id})`,
      permissionOverwrites: [
        { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
        { id: cfg.staff_role_id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
        { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels] },
      ],
      reason: `Ticket ouvert par ${user.tag}`,
    });

    db.prepare('INSERT INTO tickets (guild_id,channel_id,user_id) VALUES (?,?,?)').run(guild.id, channel.id, user.id);

    await channel.send({
      content: `<@${user.id}> <@&${cfg.staff_role_id}>`,
      embeds: [new EmbedBuilder()
        .setColor(COLORS.success).setTitle('🎫 Ticket ouvert')
        .setDescription(`Bienvenue <@${user.id}> ! Explique ta demande, le staff va te répondre dès que possible.`)
        .setTimestamp()],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_close').setLabel('Fermer le ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger)
      )],
    });
    return interaction.editReply(`✅ Ticket créé : <#${channel.id}>`);
  }

  if (customId === 'ticket_close') {
    const ticket = db.prepare(`SELECT * FROM tickets WHERE channel_id=? AND status='open'`).get(interaction.channel.id);
    if (!ticket) return interaction.reply({ content: '❌ Ce ticket est déjà fermé.', ephemeral: true });
    const cfg     = db.prepare('SELECT * FROM ticket_config WHERE guild_id = ?').get(guild.id);
    const isOwner = ticket.user_id === user.id;
    const isStaff = (cfg && interaction.member.roles.cache.has(cfg.staff_role_id)) || interaction.member.permissions.has(PermissionFlagsBits.ManageChannels);
    if (!isOwner && !isStaff) return interaction.reply({ content: '❌ Tu ne peux pas fermer ce ticket.', ephemeral: true });

    db.prepare(`UPDATE tickets SET status='closed' WHERE id=?`).run(ticket.id);
    await interaction.reply({ embeds: [new EmbedBuilder().setColor(COLORS.danger).setDescription(`🔒 Ticket fermé par <@${user.id}>. Suppression du salon dans 5 secondes...`)] });
    setTimeout(() => interaction.channel.delete(`Ticket fermé par ${user.tag}`).catch(() => {}), 5000);
    return;
  }
}

// ───────────────────────────────────────────────────────────────
// YOUTUBE WATCHER
// ───────────────────────────────────────────────────────────────
function startYoutubeWatcher(client) {
  const { YOUTUBE_API_KEY, YOUTUBE_CHANNEL_ID } = process.env;
  if (!YOUTUBE_API_KEY || !YOUTUBE_CHANNEL_ID) {
    console.log('[YouTube] Clé API ou channel ID manquant — watcher désactivé.');
    return;
  }
  cron.schedule('*/5 * * * *', async () => {
    try {
      const res   = await axios.get(`https://www.googleapis.com/youtube/v3/search?part=snippet&channelId=${YOUTUBE_CHANNEL_ID}&order=date&maxResults=1&type=video&key=${YOUTUBE_API_KEY}`);
      const video = res.data.items?.[0];
      if (!video) return;
      const videoId = video.id.videoId;
      const lastRow = db.prepare('SELECT * FROM youtube_last WHERE id = 1').get();
      if (lastRow.video_id === videoId) return;
      db.prepare(`UPDATE youtube_last SET video_id=?,checked_at=strftime('%s','now') WHERE id=1`).run(videoId);
      const { snippet } = video;
      const url = `https://www.youtube.com/watch?v=${videoId}`;
      for (const [, guild] of client.guilds.cache) {
        const ch = guild.channels.cache.find(c => c.name.includes('vidéos-taz-leaks') || c.name.includes('videos-taz-leaks'));
        if (!ch) continue;
        await ch.send({
          content: '📺 @everyone **TAZ LEAKS vient de poster une nouvelle vidéo !**',
          embeds: [new EmbedBuilder().setColor(COLORS.danger).setTitle('🔴 NOUVELLE VIDÉO')
            .setDescription(`**${snippet.title}**\n\n[► Regarder maintenant](${url})`)
            .setImage(snippet.thumbnails.high?.url ?? snippet.thumbnails.default?.url)
            .setFooter({ text: `Publiée le ${new Date(snippet.publishedAt).toLocaleDateString('fr-FR')}` }).setTimestamp()],
        });
      }
      console.log(`[YouTube] Nouvelle vidéo postée : ${snippet.title}`);
    } catch (e) { console.error('[YouTube] Erreur:', e.message); }
  });
  console.log('[YouTube] Watcher démarré (toutes les 5 min)');
}

// ───────────────────────────────────────────────────────────────
// CLIENT SETUP
// ───────────────────────────────────────────────────────────────
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
});

client.commands = new Collection();
for (const cmd of commands) client.commands.set(cmd.data.name, cmd);

// ── interactionCreate ────────────────────────────────────────
client.on('interactionCreate', async interaction => {
  if (interaction.isButton()) {
    try { await handleButton(interaction); }
    catch (err) {
      console.error('[BTN ERROR]', err);
      const reply = { content: '❌ Une erreur est survenue.', ephemeral: true };
      if (interaction.deferred || interaction.replied) await interaction.editReply(reply).catch(() => {});
      else await interaction.reply(reply).catch(() => {});
    }
    return;
  }
  if (!interaction.isChatInputCommand()) return;
  const cmd = client.commands.get(interaction.commandName);
  if (!cmd) return;
  try { await cmd.execute(interaction); }
  catch (err) {
    console.error(`[CMD ERROR] ${interaction.commandName}:`, err);
    const reply = { content: '❌ Une erreur est survenue.', ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.editReply(reply).catch(() => {});
    else await interaction.reply(reply).catch(() => {});
  }
});

// ── messageCreate ────────────────────────────────────────────
const msgCooldowns = new Map();
client.on('messageCreate', message => {
  if (message.author.bot) return;
  const uid = message.author.id;
  const now = Date.now();
  if (msgCooldowns.has(uid) && now - msgCooldowns.get(uid) < 60_000) return;
  msgCooldowns.set(uid, now);
  db.prepare('INSERT OR IGNORE INTO users (discord_id) VALUES (?)').run(uid);
  db.prepare('UPDATE users SET coins=coins+5 WHERE discord_id=?').run(uid);
});

// ── voiceStateUpdate ─────────────────────────────────────────
client.on('voiceStateUpdate', (oldState, newState) => {
  const uid = newState.id;
  if (!oldState.channelId && newState.channelId) {
    db.prepare(`INSERT OR REPLACE INTO vocal_sessions (discord_id,joined_at) VALUES (?,strftime('%s','now'))`).run(uid);
  }
  if (oldState.channelId && !newState.channelId) {
    const session = db.prepare('SELECT * FROM vocal_sessions WHERE discord_id = ?').get(uid);
    if (!session) return;
    const minutes = Math.floor((Math.floor(Date.now() / 1000) - session.joined_at) / 60);
    if (minutes > 0) {
      db.prepare('INSERT OR IGNORE INTO users (discord_id) VALUES (?)').run(uid);
      db.prepare('UPDATE users SET vocal_minutes=vocal_minutes+?,coins=coins+? WHERE discord_id=?').run(minutes, minutes, uid);
    }
    db.prepare('DELETE FROM vocal_sessions WHERE discord_id = ?').run(uid);
  }
});

// ── ready ────────────────────────────────────────────────────
client.once('ready', async () => {
  console.log(`✅ TAZ LEAKS Bot connecté : ${client.user.tag}`);
  client.user.setActivity('TAZ LEAKS', { type: 3 });

  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  try {
    const body = commands.map(c => c.data.toJSON());
    await rest.put(Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID), { body });
    console.log(`✅ ${body.length} commandes déployées !`);
  } catch (err) { console.error('❌ Erreur déploiement commands:', err); }

  startYoutubeWatcher(client);
});

client.login(process.env.DISCORD_TOKEN);
