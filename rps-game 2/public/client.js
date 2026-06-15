/* ============================================================================
   RPS ARENA — client.js
   Pure renderer + input device. The server is authoritative; this file only
   reflects state, plays animations, and forwards the player's intent.
   ========================================================================== */

(() => {
  'use strict';

  const socket = io();

  // -------------------------------------------------------------------------
  //  Cosmetic tier table (kept in sync with server.js TIERS)
  // -------------------------------------------------------------------------
  const TIERS = [
    { id: 'default',  name: 'Standard Hand',                    min: 0 },
    { id: 'stone',    name: 'Chiseled Stone / Copper',          min: 50 },
    { id: 'cyber',    name: 'Cybernetic / Neon Mech',           min: 100 },
    { id: 'obsidian', name: 'Ethereal Obsidian / Liquid Gold',  min: 300 },
    { id: 'galactic', name: 'Galactic / Celestial Void',        min: 500 },
    { id: 'godking',  name: 'God-King Chrono-Hand',             min: 1000 },
  ];
  const TIER_CLASSES = TIERS.map((t) => `tier-${t.id}`);

  function tierForWins(wins) {
    let chosen = TIERS[0];
    for (const t of TIERS) if (wins >= t.min) chosen = t;
    return chosen;
  }
  function nextTierFor(wins) {
    return TIERS.find((t) => t.min > wins) || null;
  }

  // -------------------------------------------------------------------------
  //  SVG silhouette masks for the three hand shapes
  //  Each shape is a union of simple primitives; the whole SVG's alpha becomes
  //  the CSS mask, so any background painted on .hand is clipped to the shape.
  // -------------------------------------------------------------------------
  const SHAPES = {
    rock: `
      <rect x='30' y='52' width='50' height='52' rx='22'/>
      <circle cx='38' cy='52' r='7'/>
      <circle cx='50' cy='50' r='7.5'/>
      <circle cx='62' cy='50' r='7.5'/>
      <circle cx='73' cy='53' r='6.5'/>
      <rect x='14' y='60' width='24' height='13' rx='6' transform='rotate(-30 26 66)'/>`,
    paper: `
      <rect x='29' y='20' width='10' height='58' rx='5'/>
      <rect x='42' y='12' width='10' height='66' rx='5'/>
      <rect x='55' y='16' width='10' height='62' rx='5'/>
      <rect x='68' y='24' width='10' height='54' rx='5'/>
      <rect x='28' y='58' width='52' height='50' rx='22'/>
      <rect x='12' y='60' width='24' height='13' rx='6' transform='rotate(-38 24 66)'/>`,
    scissors: `
      <rect x='36' y='14' width='10' height='58' rx='5' transform='rotate(-16 41 43)'/>
      <rect x='52' y='14' width='10' height='58' rx='5' transform='rotate(10 57 43)'/>
      <rect x='33' y='58' width='44' height='50' rx='20'/>
      <circle cx='69' cy='62' r='8'/>
      <circle cx='66' cy='74' r='7'/>
      <rect x='16' y='64' width='22' height='12' rx='6' transform='rotate(-30 27 70)'/>`,
  };

  function maskFor(shape) {
    const inner = SHAPES[shape] || SHAPES.rock;
    const svg =
      `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 130'>` +
      `<g fill='#000'>${inner}</g></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }

  /** Apply a shape (mask) to a .hand element. */
  function setShape(handEl, shape) {
    const url = maskFor(shape);
    handEl.style.webkitMaskImage = url;
    handEl.style.maskImage = url;
    handEl.dataset.shape = shape;
  }

  /** Apply a cosmetic tier class to a .hand element. */
  function setTier(handEl, tierId) {
    handEl.classList.remove(...TIER_CLASSES);
    handEl.classList.add(`tier-${tierId}`);
  }

  // -------------------------------------------------------------------------
  //  Tiny DOM helpers
  // -------------------------------------------------------------------------
  const $ = (sel) => document.querySelector(sel);
  const byId = (id) => document.getElementById(id);

  function showScreen(name) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('screen--active'));
    byId(`screen-${name}`).classList.add('screen--active');
  }

  let toastTimer = null;
  function toast(msg) {
    const el = byId('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  // -------------------------------------------------------------------------
  //  Local state
  // -------------------------------------------------------------------------
  let profile = null;     // my current profile (from server)
  let match = null;       // { you, opponent, target }
  let lockerShapeTimer = null;

  // =========================================================================
  //  LOGIN
  // =========================================================================
  byId('loginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const username = byId('usernameInput').value.trim();
    if (!username) return;
    socket.emit('login', { username });
  });

  socket.on('loginSuccess', (data) => {
    profile = data.profile;
    renderProfile();
    showScreen('menu');
    startLockerShowcase();
  });

  socket.on('profile', (p) => {
    profile = p;
    renderProfile();
  });

  // =========================================================================
  //  PROFILE / LOCKER rendering
  // =========================================================================
  function renderProfile() {
    if (!profile) return;
    const tier = tierForWins(profile.wins);
    const next = nextTierFor(profile.wins);

    // Top-bar chip
    byId('profileChip').classList.remove('hidden');
    byId('profileChip').classList.add('flex');
    byId('chipName').textContent = profile.username;
    byId('chipTier').textContent = tier.name;
    setShape(byId('chipHand'), 'rock');
    setTier(byId('chipHand'), tier.id);

    // Locker
    setTier(byId('lockerHand'), tier.id);
    byId('lockerTier').textContent = tier.name;
    byId('lockerWins').textContent = profile.wins;
    byId('statWins').textContent = profile.wins;
    byId('statLosses').textContent = profile.losses;
    byId('statRank').textContent = profile.rank ? `#${profile.rank}` : '—';

    // Progress to next tier
    const curMin = tier.min;
    const nextMin = next ? next.min : tier.min;
    const pct = next
      ? Math.min(100, Math.round(((profile.wins - curMin) / (nextMin - curMin)) * 100))
      : 100;
    byId('lockerProgress').style.width = `${pct}%`;
    byId('lockerNext').textContent = next
      ? `Next: ${next.name} — ${next.min - profile.wins} win${next.min - profile.wins === 1 ? '' : 's'} to go`
      : 'Max tier reached — you are a legend.';
  }

  // Cycle the locker hand through the three shapes so the cosmetic is shown
  // on rock, paper AND scissors.
  function startLockerShowcase() {
    const shapes = ['rock', 'paper', 'scissors'];
    let i = 0;
    const apply = () => {
      const h = byId('lockerHand');
      setShape(h, shapes[i % shapes.length]);
      h.classList.remove('revealed');
      void h.offsetWidth;
      h.classList.add('revealed');
      i++;
    };
    apply();
    clearInterval(lockerShapeTimer);
    lockerShapeTimer = setInterval(apply, 2500);
  }

  // =========================================================================
  //  LEADERBOARD
  // =========================================================================
  socket.on('leaderboard', (entries) => {
    const ol = byId('leaderboard');
    ol.innerHTML = '';
    const tierColors = {
      default: '#e7a980', stone: '#ffb054', cyber: '#00ffd2',
      obsidian: '#ffc350', galactic: '#9a5aff', godking: '#ffd75a',
    };
    entries.forEach((e) => {
      const li = document.createElement('li');
      li.className = 'lb-row';
      if (e.rank === 1) li.classList.add('lb-row--top1');
      else if (e.rank === 2) li.classList.add('lb-row--top2');
      else if (e.rank === 3) li.classList.add('lb-row--top3');
      const medal = e.rank === 1 ? '👑' : e.rank === 2 ? '🥈' : e.rank === 3 ? '🥉' : e.rank;
      li.innerHTML =
        `<span class="lb-rank">${medal}</span>` +
        `<span class="lb-tierdot" style="background:${tierColors[e.tier] || '#888'}"></span>` +
        `<span class="lb-name">${escapeHtml(e.username)}</span>` +
        `<span class="lb-wins">${e.wins} W</span>`;
      ol.appendChild(li);
    });
  });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // =========================================================================
  //  MENU actions
  // =========================================================================
  byId('btnQuick').addEventListener('click', () => {
    socket.emit('quickMatch');
  });
  byId('btnCreate').addEventListener('click', () => {
    socket.emit('createPrivate');
  });
  byId('btnJoin').addEventListener('click', joinPrivate);
  byId('joinCodeInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') joinPrivate();
  });
  function joinPrivate() {
    const code = byId('joinCodeInput').value.trim().toUpperCase();
    byId('menuError').textContent = '';
    if (code.length < 4) {
      byId('menuError').textContent = 'Enter a valid room code.';
      return;
    }
    socket.emit('joinPrivate', { code });
  }

  socket.on('errorMsg', (d) => {
    byId('menuError').textContent = d.message || 'Something went wrong.';
    toast(d.message || 'Error');
  });

  // =========================================================================
  //  MATCHMAKING / WAITING
  // =========================================================================
  socket.on('waiting', () => {
    byId('waitingTitle').textContent = 'Finding opponent…';
    byId('waitingSub').textContent = 'Searching for a worthy challenger.';
    byId('roomCodeBox').classList.add('hidden');
    showScreen('waiting');
  });

  socket.on('roomCreated', (d) => {
    byId('waitingTitle').textContent = 'Waiting for friend…';
    byId('waitingSub').textContent = 'They join with your code.';
    byId('roomCode').textContent = d.code;
    byId('roomCodeBox').classList.remove('hidden');
    showScreen('waiting');
  });

  byId('btnCopyCode').addEventListener('click', () => {
    const code = byId('roomCode').textContent;
    navigator.clipboard?.writeText(code).then(
      () => toast('Code copied!'),
      () => toast(code)
    );
  });

  byId('btnCancel').addEventListener('click', () => {
    socket.emit('cancelMatchmaking');
  });
  socket.on('matchmakingCancelled', () => {
    socket.emit('getProfile');
    showScreen('menu');
  });

  // =========================================================================
  //  MATCH START
  // =========================================================================
  socket.on('matchFound', (data) => {
    match = data;
    // Names + dot trackers
    byId('youName').textContent = data.you.username;
    byId('oppName').textContent = data.opponent.username;
    buildDots('youDots', data.target);
    buildDots('oppDots', data.target);

    // Apply each player's prestige cosmetic to their hand.
    setTier(byId('youHand'), data.you.profile.tier);
    setTier(byId('oppHand'), data.opponent.profile.tier);
    setShape(byId('youHand'), 'rock');
    setShape(byId('oppHand'), 'rock');

    resetReveals();
    byId('roundStatus').textContent = 'Get ready…';
    showScreen('game');
    toast(`Match found vs ${data.opponent.username}!`);
  });

  function buildDots(id, n) {
    const el = byId(id);
    el.innerHTML = '';
    for (let i = 0; i < n; i++) el.appendChild(document.createElement('i'));
  }
  function setDots(id, score) {
    [...byId(id).children].forEach((dot, i) => dot.classList.toggle('on', i < score));
  }

  // =========================================================================
  //  ROUND LIFECYCLE
  // =========================================================================
  let myChoice = null;

  socket.on('roundStart', (d) => {
    myChoice = null;
    byId('roundLabel').textContent = `ROUND ${d.round}`;
    byId('roundStatus').textContent = 'Choose your move!';
    resetReveals();

    // Reset both hands to a neutral fist.
    setShape(byId('youHand'), 'rock');
    setShape(byId('oppHand'), 'rock');
    byId('youHand').classList.remove('revealed');
    byId('oppHand').classList.remove('revealed');

    // Enable move buttons.
    document.querySelectorAll('.move-btn').forEach((b) => {
      b.disabled = false;
      b.classList.remove('selected');
    });

    // Run the countdown bar.
    runTimer(d.duration);
  });

  socket.on('opponentChose', () => {
    if (myChoice) byId('roundStatus').textContent = 'Both locked in!';
    else byId('roundStatus').textContent = 'Opponent locked in — your move!';
  });

  document.querySelectorAll('.move-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (myChoice) return;
      myChoice = btn.dataset.move;
      socket.emit('choose', { choice: myChoice });
      document.querySelectorAll('.move-btn').forEach((b) => {
        b.disabled = true;
        b.classList.toggle('selected', b === btn);
      });
      byId('roundStatus').textContent = 'Waiting for opponent…';
    });
  });

  // The synchronized "Rock, Paper, Scissors, SHOOT!" reveal.
  socket.on('roundReveal', (d) => {
    stopTimer();
    document.querySelectorAll('.move-btn').forEach((b) => (b.disabled = true));
    byId('roundStatus').textContent = 'Rock… Paper… Scissors…';

    const youHand = byId('youHand');
    const oppHand = byId('oppHand');
    const youStage = $('.hand-stage--you');
    const oppStage = $('.hand-stage--opp');

    // Both hands start as fists and pump 3 times in unison.
    setShape(youHand, 'rock');
    setShape(oppHand, 'rock');
    [youStage, oppStage].forEach((s) => {
      s.classList.remove('shaking');
      void s.offsetWidth; // restart animation
      s.classList.add('shaking');
    });

    // On the 4th beat (~1500ms) the fists morph into the real choices.
    setTimeout(() => {
      [youStage, oppStage].forEach((s) => s.classList.remove('shaking'));
      setShape(youHand, d.you.choice);
      setShape(oppHand, d.opponent.choice);
      [youHand, oppHand].forEach((h) => {
        h.classList.remove('revealed');
        void h.offsetWidth;
        h.classList.add('revealed');
      });

      // Announce outcome + reveal labels.
      const labels = {
        rock: '✊ Rock', paper: '✋ Paper', scissors: '✌️ Scissors',
      };
      showReveal('youReveal', labels[d.you.choice] + (d.you.autoPicked ? ' (auto)' : ''),
        d.outcome);
      showReveal('oppReveal', labels[d.opponent.choice] + (d.opponent.autoPicked ? ' (auto)' : ''),
        d.outcome === 'win' ? 'loss' : d.outcome === 'loss' ? 'win' : 'tie');

      byId('roundStatus').textContent =
        d.outcome === 'win' ? 'You win the round! 🎉'
        : d.outcome === 'loss' ? 'You lost the round.'
        : "It's a tie!";

      // Update score dots.
      setDots('youDots', scoreForMe(d.scores));
      setDots('oppDots', scoreForOpp(d.scores));
    }, 1500);
  });

  // The scores object is keyed by socket id; resolve mine vs the opponent's.
  function scoreForMe(scores) {
    return scores[socket.id] ?? 0;
  }
  function scoreForOpp(scores) {
    const otherId = Object.keys(scores).find((k) => k !== socket.id);
    return otherId ? scores[otherId] : 0;
  }

  function showReveal(id, text, outcome) {
    const el = byId(id);
    el.textContent = text;
    el.className = `reveal-label show ${outcome}`;
  }
  function resetReveals() {
    ['youReveal', 'oppReveal'].forEach((id) => {
      byId(id).className = 'reveal-label';
      byId(id).textContent = '';
    });
  }

  // -------- Timer bar --------
  let timerEl = null;
  function runTimer(duration) {
    const fill = byId('timerFill');
    fill.classList.remove('run');
    fill.style.transform = ''; // clear any frozen transform from a prior round
    void fill.offsetWidth;
    fill.style.animationDuration = `${duration}ms`;
    fill.classList.add('run');
  }
  function stopTimer() {
    const fill = byId('timerFill');
    // Freeze the bar where it is.
    const cs = getComputedStyle(fill);
    fill.style.transform = cs.transform;
    fill.classList.remove('run');
  }

  // =========================================================================
  //  MATCH OVER
  // =========================================================================
  socket.on('matchOver', (d) => {
    profile = d.profile;
    const won = d.result === 'win';
    byId('overTitle').textContent = won ? 'VICTORY' : 'DEFEAT';
    byId('overTitle').style.color = won ? '#22c55e' : '#fb5e6b';
    byId('overSub').textContent = won
      ? `You won the match ${d.finalScores[socket.id]}–${scoreForOpp(d.finalScores)}!`
      : `You lost ${scoreForMe(d.finalScores)}–${scoreForOpp(d.finalScores)}. Run it back?`;

    // Show the (possibly newly upgraded) hand.
    const tier = tierForWins(profile.wins);
    setTier(byId('overHand'), tier.id);
    setShape(byId('overHand'), 'rock');

    // Tier-up celebration.
    if (d.tierUp) {
      byId('tierUp').classList.remove('hidden');
      byId('tierUpName').textContent = d.tierUp.name;
    } else {
      byId('tierUp').classList.add('hidden');
    }

    byId('rematchHint').textContent = '';
    byId('btnRematch').disabled = false;
    renderProfile();
    showScreen('over');
  });

  byId('btnRematch').addEventListener('click', () => {
    socket.emit('rematch');
    byId('btnRematch').disabled = true;
    byId('rematchHint').textContent = 'Waiting for opponent to accept…';
  });
  socket.on('rematchRequested', () => {
    byId('rematchHint').textContent = 'Opponent wants a rematch!';
  });

  byId('btnMenu').addEventListener('click', () => {
    socket.emit('leaveRoom');
    socket.emit('getProfile');
    showScreen('menu');
  });

  byId('btnForfeit').addEventListener('click', () => {
    if (confirm('Forfeit this match?')) {
      socket.emit('leaveRoom');
      socket.emit('getProfile');
      showScreen('menu');
      toast('You forfeited the match.');
    }
  });

  // =========================================================================
  //  OPPONENT LEFT
  // =========================================================================
  socket.on('opponentLeft', (d) => {
    const screen = document.querySelector('.screen--active').id;
    if (screen === 'screen-game') {
      toast('Opponent left — match abandoned.');
    } else if (screen === 'screen-over') {
      byId('rematchHint').textContent = 'Opponent left the room.';
      byId('btnRematch').disabled = true;
    } else {
      toast('Opponent left.');
    }
    socket.emit('getProfile');
    if (screen === 'screen-game' || screen === 'screen-waiting') showScreen('menu');
  });

  // =========================================================================
  //  Connection status
  // =========================================================================
  socket.on('connect', () => {
    // Re-login automatically if we already have a profile (e.g. reconnect).
    if (profile) socket.emit('login', { username: profile.username });
  });
  socket.on('disconnect', () => toast('Disconnected from server…'));
})();
