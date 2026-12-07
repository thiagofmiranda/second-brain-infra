# galaxy

The vault as a 3D galaxy (Three.js): notes are stars (size by PageRank), communities are
nebulae, links are faint threads with comets running along them, and new inbox captures fly
in as comets and light up. An analysis panel lists the nebulae, the bridge notes
(betweenness), notes close in meaning but not linked, links between notes far apart in
meaning, and loose notes. A timeline replays the growth of the vault, and the "meaning"
view moves every star to its place in the semantic map (PCA of the bge-m3 embeddings).

The page shows titles and paths only. Note text never leaves home.

## How the data gets here

```
brain-core  GET /api/graph   (home, behind Access + service token)
     │  hourly, by the brain-mcp Worker cron
     ▼
GRAPH_KV  "graph.json"        (Cloudflare KV)
     │
     ▼
brain-galaxy Worker  /graph.json + static page   (custom domain behind Access)
```

The galaxy works with home offline (it shows the last copy) and holds no secrets.

## Security

- Cloudflare Access (self-hosted application) on the custom domain, allowed for your e-mail only.
- The Worker checks the Access token again on every request (signature, issuer, audience,
  expiry, e-mail), so a dashboard mistake does not open the graph. `workers_dev` and preview
  URLs are off.
- Strict CSP: scripts only from the site itself plus the import map by hash; nothing loaded
  from other sites (three.js is copied into `public/vendor/`).
- Never commit a real `graph.json`: it holds private note titles. `.gitignore` covers it.

## Develop

```sh
npm install
npm run sample                 # regenerate sample/graph.sample.json (made-up notes)
npm run preview                # http://localhost:8787 with the sample graph
npm run preview -- path/to/graph.json   # or with a real export from `brain-core graph`
npm test                       # layout and analysis (node:test), Access check (vitest)
```

## Deploy

1. Create a KV namespace and bind it as `GRAPH_KV` in both this Worker and brain-mcp
   (see `worker/wrangler.toml.example`).
2. Create an Access self-hosted application (Public DNS) for `galaxy.<domain>` allowing only
   your e-mail; copy its AUD tag. For MFA, turn on Access's own MFA methods in Access settings
   and pick "Customize MFA settings" on this app. MFA devices are enrolled on the App Launcher's
   Account page, so the App Launcher needs a policy too (the same e-mail-only policy works).
3. `cp wrangler.toml.example wrangler.toml`, fill in the domain, team, AUD and KV id
   (keep the real file in your private instance repo), then `npm run deploy`.
