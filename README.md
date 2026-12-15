# Neon Arena

Low-poly neon arena shooter. Three.js client, authoritative Node.js + Express + Socket.io server, one port, one service.

## Run locally
```bash
npm install
npm start
```
Open http://localhost:3000. Click **Create room**, then open a second tab (or send the 4-letter code to a friend on your network) and click **Join room**. A round starts when 2+ players are in.

## Controls
WASD move · Space jump · Shift dash · Mouse aim · Left click fire · Click the canvas to lock the mouse (Esc releases) · M mute

## Deploy
Needs Node 18+. The server reads `PORT` from the environment and serves `/public` plus WebSockets from the same port.

**Render:** push this folder to a GitHub repo, then New → Web Service → pick the repo. Build command `npm install`, start command `npm start`. Deploy, then share the `onrender.com` URL.

**Railway:** push to GitHub, then New Project → Deploy from GitHub repo. Railway detects Node and runs `npm start`. In Settings → Networking, click **Generate Domain**.

## Notes
- Rooms live in memory, so run a single instance (no horizontal scaling).
- Three.js loads from the jsDelivr CDN (pinned to 0.160.0); players need internet access.
- Tuning: constants sit at the top of `server.js` (`CFG`, `ROUND`, `RESPAWN`, `MAXP`).
