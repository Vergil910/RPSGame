# ⚔ RPS Arena

Online multiplayer **Rock Paper Scissors** with ranked progression, a global
leaderboard, and a six-tier prestige cosmetic system for your hands.

Built with **Node.js + Express + Socket.io** (authoritative backend) and a
**single-page HTML/Tailwind/vanilla-JS** frontend.

---

## Features

- **Best-of-5** matches (first to 3 points).
- **Quick Match** (random matchmaking) **and Play with Friend** (shareable 5-char room codes).
- **Server-authoritative** rounds — choices are validated and kept secret until
  both players commit (or the timer expires). A tampered client can't fake a win.
- **"Rock, Paper, Scissors, SHOOT!"** — both hands pump 3 times in sync, then
  morph into the chosen shape on the 4th beat.
- **Ranking + global "Most Wins" leaderboard** with prestige styling for the top 3.
- **Six cosmetic tiers** rendered entirely in CSS (gradients, masks, animated
  textures, orbiting runes, particle trails):

  | Wins | Tier | Look |
  |------|------|------|
  | 0    | Standard Hand | Clean human hand |
  | 50   | Chiseled Stone / Copper | Stone facets + glowing copper veins |
  | 100  | Cybernetic / Neon Mech | Carbon fiber + travelling neon LED lines |
  | 300  | Ethereal Obsidian / Liquid Gold | Black glass + flowing gold cracks |
  | 500  | Galactic / Celestial Void | Moving nebula + starfield + cosmic aura |
  | 1000 | God-King Chrono-Hand | Shifting divine armor, orbiting runes, particle trail |

- **Mock JSON database** (`db.json`) — auto-created and seeded with demo
  champions so the leaderboard and every tier are testable immediately.

---

## Requirements

You need **Node.js 18+** installed (this machine didn't have it — grab it from
<https://nodejs.org> or `brew install node`).

## Run it

```bash
cd rps-game
npm install
npm start
```

Then open **http://localhost:3000** in two browser tabs/windows.

### Try it out

- **Preview cosmetics instantly:** log in as `ChronoKing` (1000 wins → God-King),
  `NebulaQueen` (500), `GoldFracture` (300), `NeonRei` (100), or `CopperFist` (50).
- **Quick Match:** open two tabs, log in with different names, hit *Quick Match*
  in both — they'll pair automatically.
- **Play with Friend:** *Create* a room in one tab, copy the code, *Join* with it
  in the other.

> ⚠️ Quick Match needs two players. With a single tab you'll sit in the queue —
> open a second tab to get matched.

---

## Project structure

```
rps-game/
├── package.json
├── server.js            # Express + Socket.io authoritative game server
├── db.json              # mock database (auto-created on first run)
└── public/
    ├── index.html       # single-page app shell (Tailwind CDN)
    ├── styles.css       # screens, layout + the 6 cosmetic tiers & animations
    └── client.js        # Socket.io client, SVG-mask hand renderer, animations
```

## How the hands are drawn

Each hand is a `<div>` whose **shape** is an SVG silhouette (rock / paper /
scissors) applied as a CSS `mask`. Because the silhouette is a mask, any
background painted on the div is clipped to the hand shape — so each tier just
layers richer animated backgrounds (textures, veins, LEDs, nebula, gold cracks)
inside the same silhouette, plus sibling layers (aura, orbiting runes, particle
trail) that bleed outside it. Swapping `rock`→`paper`→`scissors` just swaps the
mask, which is how the reveal morph works.

## Anti-cheat notes

- The only legal moves are validated server-side (`rock|paper|scissors`).
- A player's choice is **never** relayed to the opponent — the server only emits
  `opponentChose` (a "they're locked in" signal). Actual choices are sent solely
  in the synchronized `roundReveal`, after both have committed.
- All scoring, win persistence, and leaderboard updates happen on the server.
- Disconnect mid-match → the opponent is notified (match abandoned).
