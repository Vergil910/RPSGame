/**
 * ============================================================================
 *  RPS ARENA — Authoritative Game Server
 * ============================================================================
 *  Node.js + Express + Socket.io
 *
 *  Responsibilities:
 *    - Serve the single-page frontend (./public)
 *    - Account persistence in a mock JSON database (./db.json)
 *    - Matchmaking: Quick Match queue + private friend rooms (room codes)
 *    - Authoritative Best-of-5 (first to 3) match state machine
 *    - Server-side choice validation & secrecy (anti-cheat: choices are NEVER
 *      relayed to the opponent until BOTH have committed or the timer expires)
 *    - Win tracking, ranking, and a global "Most Wins" leaderboard
 *
 *  The client is purely a renderer + input device. All scoring decisions are
 *  made here so a tampered client cannot fake a win.
 * ============================================================================
 */

'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

// ----------------------------------------------------------------------------
//  Configuration constants
// ----------------------------------------------------------------------------
const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'db.json');

const WINS_TO_TAKE_MATCH = 3; // first to 3 points (Best of 5)
const CHOICE_TIME_MS = 8000; // time players get to make a secret choice
const REVEAL_ANIMATION_MS = 4200; // time the client spends on the 3-pump + reveal
const LEADERBOARD_SIZE = 10;

// The only legal moves. Used to validate untrusted client input.
const MOVES = ['rock', 'paper', 'scissors'];

// What each move beats. The single source of truth for round resolution.
const BEATS = {
  rock: 'scissors',
  paper: 'rock',
  scissors: 'paper',
};

// Cosmetic tier thresholds (must stay in sync with the client's tier table).
const TIERS = [
  { id: 'godking', name: 'God-King Chrono-Hand', minWins: 1000 },
  { id: 'galactic', name: 'Galactic / Celestial Void', minWins: 500 },
  { id: 'obsidian', name: 'Ethereal Obsidian / Liquid Gold', minWins: 300 },
  { id: 'cyber', name: 'Cybernetic / Neon Mech', minWins: 100 },
  { id: 'stone', name: 'Chiseled Stone / Copper', minWins: 50 },
  { id: 'default', name: 'Standard Hand', minWins: 0 },
];

/** Resolve a win-count into its cosmetic tier descriptor. */
function tierForWins(wins) {
  return TIERS.find((t) => wins >= t.minWins) || TIERS[TIERS.length - 1];
}

// ----------------------------------------------------------------------------
//  Mock database (a single JSON file acting as our persistence layer)
// ----------------------------------------------------------------------------
/**
 * Shape:
 * {
 *   users: {
 *     "<lowercaseUsername>": {
 *       username, wins, losses, gamesPlayed, createdAt, lastSeen
 *     }
 *   }
 * }
 */
let db = { users: {} };

function loadDB() {
  try {
    if (fs.existsSync(DB_PATH)) {
      db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
      if (!db.users) db.users = {};
    } else {
      seedDB();
      saveDB();
    }
  } catch (err) {
    console.error('[db] Failed to load, starting fresh:', err.message);
    db = { users: {} };
    seedDB();
    saveDB();
  }
}

// Seed a handful of demo champions so the leaderboard & tiers are testable
// immediately on a fresh install.
function seedDB() {
  const seeds = [
    ['ChronoKing', 1240],
    ['NebulaQueen', 712],
    ['GoldFracture', 388],
    ['NeonRei', 154],
    ['CopperFist', 61],
    ['Rookie', 12],
  ];
  for (const [username, wins] of seeds) {
    db.users[username.toLowerCase()] = {
      username,
      wins,
      losses: Math.floor(wins * 0.6),
      gamesPlayed: Math.floor(wins * 1.6),
      createdAt: Date.now(),
      lastSeen: Date.now(),
    };
  }
}

// Debounced disk write so rapid updates don't thrash the filesystem.
let saveTimer = null;
function saveDB() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
    } catch (err) {
      console.error('[db] Save failed:', err.message);
    }
  }, 250);
}

/** Fetch an existing user or create a brand-new account. */
function getOrCreateUser(rawName) {
  const username = String(rawName || '').trim().slice(0, 16) || 'Player';
  const key = username.toLowerCase();
  if (!db.users[key]) {
    db.users[key] = {
      username,
      wins: 0,
      losses: 0,
      gamesPlayed: 0,
      createdAt: Date.now(),
      lastSeen: Date.now(),
    };
  }
  db.users[key].lastSeen = Date.now();
  // Keep the display-cased name fresh on each login.
  db.users[key].username = username;
  saveDB();
  return db.users[key];
}

/** Build a client-safe profile payload (adds derived tier + progress info). */
function profileFor(username) {
  const user = db.users[username.toLowerCase()];
  if (!user) return null;
  const tier = tierForWins(user.wins);
  // Find the next tier above the current one (TIERS is sorted high->low).
  const idx = TIERS.findIndex((t) => t.id === tier.id);
  const nextTier = idx > 0 ? TIERS[idx - 1] : null;
  return {
    username: user.username,
    wins: user.wins,
    losses: user.losses,
    gamesPlayed: user.gamesPlayed,
    tier: tier.id,
    tierName: tier.name,
    rank: rankFor(user.username),
    nextTier: nextTier
      ? { id: nextTier.id, name: nextTier.name, minWins: nextTier.minWins }
      : null,
  };
}

/** 1-based global rank of a user, ordered by total wins. */
function rankFor(username) {
  const sorted = Object.values(db.users).sort((a, b) => b.wins - a.wins);
  return sorted.findIndex((u) => u.username === username) + 1;
}

/** Top-N leaderboard entries with their tier for prestige styling. */
function leaderboard() {
  return Object.values(db.users)
    .sort((a, b) => b.wins - a.wins || a.username.localeCompare(b.username))
    .slice(0, LEADERBOARD_SIZE)
    .map((u, i) => ({
      rank: i + 1,
      username: u.username,
      wins: u.wins,
      losses: u.losses,
      tier: tierForWins(u.wins).id,
      tierName: tierForWins(u.wins).name,
    }));
}

// ----------------------------------------------------------------------------
//  Express + Socket.io bootstrap
// ----------------------------------------------------------------------------
const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

// Lightweight REST endpoint for the leaderboard (handy for debugging / SSR).
app.get('/api/leaderboard', (_req, res) => res.json(leaderboard()));

// ----------------------------------------------------------------------------
//  In-memory runtime state (rooms + matchmaking queue)
// ----------------------------------------------------------------------------
/** roomCode -> room object */
const rooms = new Map();
/** socket.id waiting for a Quick Match (at most one entry) */
let quickQueue = [];

/** Generate a short, human-friendly, unambiguous room code. */
function makeRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion
  let code;
  do {
    code = Array.from({ length: 5 }, () =>
      alphabet[Math.floor(Math.random() * alphabet.length)]
    ).join('');
  } while (rooms.has(code));
  return code;
}

/**
 * Room shape:
 * {
 *   code, isPrivate, status: 'waiting' | 'choosing' | 'revealing' | 'over',
 *   round, players: [ { socketId, username, score, choice, autoPicked } ],
 *   timer: <Timeout|null>, rematchVotes: Set<socketId>
 * }
 */
function createRoom(isPrivate) {
  const code = makeRoomCode();
  const room = {
    code,
    isPrivate,
    status: 'waiting',
    round: 0,
    players: [],
    timer: null,
    rematchVotes: new Set(),
  };
  rooms.set(code, room);
  return room;
}

function playerEntry(socket, username) {
  return {
    socketId: socket.id,
    username,
    score: 0,
    choice: null,
    autoPicked: false,
  };
}

/** The opponent of `socketId` within a room (2-player rooms). */
function opponentOf(room, socketId) {
  return room.players.find((p) => p.socketId !== socketId) || null;
}

function clearRoomTimer(room) {
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
}

function destroyRoom(room) {
  if (!room) return;
  clearRoomTimer(room);
  rooms.delete(room.code);
}

// ----------------------------------------------------------------------------
//  Match flow
// ----------------------------------------------------------------------------
function startMatch(room) {
  room.status = 'choosing';
  room.round = 0;
  for (const p of room.players) {
    p.score = 0;
    p.choice = null;
    p.autoPicked = false;
  }
  room.rematchVotes.clear();

  // Tell each player who they're facing (personalised payload).
  for (const p of room.players) {
    const opp = opponentOf(room, p.socketId);
    io.to(p.socketId).emit('matchFound', {
      roomCode: room.code,
      you: { username: p.username, profile: profileFor(p.username) },
      opponent: {
        username: opp.username,
        profile: profileFor(opp.username),
      },
      target: WINS_TO_TAKE_MATCH,
    });
  }

  // Small delay so the "match found" splash can show before round 1.
  setTimeout(() => startRound(room), 1200);
}

function startRound(room) {
  if (!rooms.has(room.code) || room.players.length < 2) return;
  room.round += 1;
  room.status = 'choosing';
  for (const p of room.players) {
    p.choice = null;
    p.autoPicked = false;
  }

  const scores = scoreSnapshot(room);
  for (const p of room.players) {
    io.to(p.socketId).emit('roundStart', {
      round: room.round,
      duration: CHOICE_TIME_MS,
      scores,
    });
  }

  // Server-side authority over the choice window.
  clearRoomTimer(room);
  room.timer = setTimeout(() => forceResolve(room), CHOICE_TIME_MS);
}

/** Called when the choice timer expires — auto-assign for anyone idle. */
function forceResolve(room) {
  if (room.status !== 'choosing') return;
  for (const p of room.players) {
    if (!p.choice) {
      p.choice = MOVES[Math.floor(Math.random() * MOVES.length)];
      p.autoPicked = true;
    }
  }
  resolveRound(room);
}

function scoreSnapshot(room) {
  const out = {};
  for (const p of room.players) out[p.socketId] = p.score;
  return out;
}

/** Decide the round, update scores, broadcast the synchronized reveal. */
function resolveRound(room) {
  clearRoomTimer(room);
  room.status = 'revealing';

  const [a, b] = room.players;
  let roundWinnerId = null; // null === tie
  if (a.choice !== b.choice) {
    roundWinnerId = BEATS[a.choice] === b.choice ? a.socketId : b.socketId;
  }
  if (roundWinnerId) {
    const winner = room.players.find((p) => p.socketId === roundWinnerId);
    winner.score += 1;
  }

  const scores = scoreSnapshot(room);

  // Personalised reveal so each client knows which hand is "yours".
  for (const p of room.players) {
    const opp = opponentOf(room, p.socketId);
    io.to(p.socketId).emit('roundReveal', {
      you: { choice: p.choice, autoPicked: p.autoPicked },
      opponent: { choice: opp.choice, autoPicked: opp.autoPicked },
      outcome:
        roundWinnerId === null
          ? 'tie'
          : roundWinnerId === p.socketId
          ? 'win'
          : 'loss',
      scores,
      target: WINS_TO_TAKE_MATCH,
    });
  }

  // Wait for the client-side 3-pump animation + reveal to play out, then
  // either end the match or start the next round.
  room.timer = setTimeout(() => {
    const someoneWon = room.players.some((p) => p.score >= WINS_TO_TAKE_MATCH);
    if (someoneWon) {
      endMatch(room);
    } else {
      startRound(room);
    }
  }, REVEAL_ANIMATION_MS);
}

/** Finalise the match: persist results, update leaderboard, notify both. */
function endMatch(room) {
  clearRoomTimer(room);
  room.status = 'over';

  const winner = room.players.reduce((hi, p) => (p.score > hi.score ? p : hi));
  const loser = opponentOf(room, winner.socketId);

  // Persist to the mock DB (authoritative — clients never touch this).
  const wUser = db.users[winner.username.toLowerCase()];
  const lUser = db.users[loser.username.toLowerCase()];
  if (wUser) {
    wUser.wins += 1;
    wUser.gamesPlayed += 1;
  }
  if (lUser) {
    lUser.losses += 1;
    lUser.gamesPlayed += 1;
  }
  saveDB();

  for (const p of room.players) {
    const updated = profileFor(p.username);
    const prevProfile = p.socketId === winner.socketId ? wUser : lUser;
    io.to(p.socketId).emit('matchOver', {
      result: p.socketId === winner.socketId ? 'win' : 'loss',
      winner: winner.username,
      finalScores: scoreSnapshot(room),
      profile: updated,
      // Did this win cross a tier boundary? (winner only)
      tierUp:
        p.socketId === winner.socketId && prevProfile
          ? crossedTier(prevProfile.wins - 1, prevProfile.wins)
          : null,
    });
  }

  broadcastLeaderboard();
  // Room stays alive briefly so players can request a rematch.
}

/** If `before`->`after` wins crossed a tier threshold, return the new tier. */
function crossedTier(before, after) {
  const t1 = tierForWins(before);
  const t2 = tierForWins(after);
  return t1.id !== t2.id ? { id: t2.id, name: t2.name } : null;
}

function broadcastLeaderboard() {
  io.emit('leaderboard', leaderboard());
}

/** Handle a player abandoning a live match (disconnect or explicit leave). */
function handleLeave(room, socketId, reason) {
  if (!room) return;
  const leaver = room.players.find((p) => p.socketId === socketId);
  const opp = opponentOf(room, socketId);

  // If the match was in progress, the remaining player wins by forfeit.
  if (opp && room.status !== 'over' && room.players.length === 2) {
    clearRoomTimer(room);
    io.to(opp.socketId).emit('opponentLeft', { reason });
  } else if (opp && room.status === 'over') {
    io.to(opp.socketId).emit('opponentLeft', { reason });
  }
  destroyRoom(room);
}

/** Locate the room a socket currently belongs to. */
function roomOfSocket(socketId) {
  for (const room of rooms.values()) {
    if (room.players.some((p) => p.socketId === socketId)) return room;
  }
  return null;
}

// ----------------------------------------------------------------------------
//  Socket.io connection handling
// ----------------------------------------------------------------------------
io.on('connection', (socket) => {
  // Each socket gets a username once it logs in.
  socket.data.username = null;

  // ---- Account login / creation ----
  socket.on('login', (payload) => {
    const user = getOrCreateUser(payload && payload.username);
    socket.data.username = user.username;
    socket.emit('loginSuccess', { profile: profileFor(user.username) });
    socket.emit('leaderboard', leaderboard());
  });

  socket.on('getLeaderboard', () => {
    socket.emit('leaderboard', leaderboard());
  });

  socket.on('getProfile', () => {
    if (socket.data.username) {
      socket.emit('profile', profileFor(socket.data.username));
    }
  });

  // ---- Quick Match (random matchmaking) ----
  socket.on('quickMatch', () => {
    if (!socket.data.username) return;
    leaveAllQueues(socket.id);

    // Is there someone already waiting? Pair them up.
    const waitingId = quickQueue.find((id) => id !== socket.id);
    if (waitingId) {
      quickQueue = quickQueue.filter((id) => id !== waitingId);
      const waitingSocket = io.sockets.sockets.get(waitingId);
      if (!waitingSocket) {
        // Stale entry; queue ourselves instead.
        quickQueue.push(socket.id);
        socket.emit('waiting', { mode: 'quick' });
        return;
      }
      const room = createRoom(false);
      room.players.push(playerEntry(waitingSocket, waitingSocket.data.username));
      room.players.push(playerEntry(socket, socket.data.username));
      startMatch(room);
    } else {
      quickQueue.push(socket.id);
      socket.emit('waiting', { mode: 'quick' });
    }
  });

  // ---- Private room: create ----
  socket.on('createPrivate', () => {
    if (!socket.data.username) return;
    leaveAllQueues(socket.id);
    const room = createRoom(true);
    room.players.push(playerEntry(socket, socket.data.username));
    socket.emit('roomCreated', { code: room.code });
  });

  // ---- Private room: join by code ----
  socket.on('joinPrivate', (payload) => {
    if (!socket.data.username) return;
    const code = String((payload && payload.code) || '')
      .toUpperCase()
      .trim();
    const room = rooms.get(code);
    if (!room) {
      socket.emit('errorMsg', { message: 'Room not found. Check the code.' });
      return;
    }
    if (room.players.length >= 2) {
      socket.emit('errorMsg', { message: 'That room is already full.' });
      return;
    }
    leaveAllQueues(socket.id);
    room.players.push(playerEntry(socket, socket.data.username));
    startMatch(room);
  });

  // ---- Cancel matchmaking / leave a room before/after a match ----
  socket.on('cancelMatchmaking', () => {
    quickQueue = quickQueue.filter((id) => id !== socket.id);
    const room = roomOfSocket(socket.id);
    if (room && room.status === 'waiting') {
      // Creator bailed on an empty private room.
      destroyRoom(room);
    }
    socket.emit('matchmakingCancelled');
  });

  socket.on('leaveRoom', () => {
    const room = roomOfSocket(socket.id);
    handleLeave(room, socket.id, 'left');
  });

  // ---- Secret choice submission (server validates & keeps it hidden) ----
  socket.on('choose', (payload) => {
    const room = roomOfSocket(socket.id);
    if (!room || room.status !== 'choosing') return;
    const move = payload && payload.choice;
    if (!MOVES.includes(move)) return; // reject tampered input

    const me = room.players.find((p) => p.socketId === socket.id);
    if (!me || me.choice) return; // already locked in this round

    me.choice = move;
    me.autoPicked = false;

    // Tell the opponent only that we've committed — NOT what we picked.
    const opp = opponentOf(room, socket.id);
    if (opp) io.to(opp.socketId).emit('opponentChose');

    // Both committed? Resolve immediately.
    if (room.players.every((p) => p.choice)) {
      resolveRound(room);
    }
  });

  // ---- Rematch handshake (both players must agree) ----
  socket.on('rematch', () => {
    const room = roomOfSocket(socket.id);
    if (!room || room.status !== 'over') return;
    room.rematchVotes.add(socket.id);
    const opp = opponentOf(room, socket.id);
    if (opp) io.to(opp.socketId).emit('rematchRequested');

    if (room.players.every((p) => room.rematchVotes.has(p.socketId))) {
      startMatch(room);
    }
  });

  // ---- Disconnect cleanup ----
  socket.on('disconnect', () => {
    quickQueue = quickQueue.filter((id) => id !== socket.id);
    const room = roomOfSocket(socket.id);
    handleLeave(room, socket.id, 'disconnected');
  });

  function leaveAllQueues(id) {
    quickQueue = quickQueue.filter((q) => q !== id);
  }
});

// ----------------------------------------------------------------------------
//  Launch
// ----------------------------------------------------------------------------
loadDB();
httpServer.listen(PORT, () => {
  console.log(`\n  ⚔  RPS ARENA running at http://localhost:${PORT}\n`);
});
