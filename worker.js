const json = (d, s = 200) => Response.json(d, { status: s });

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (!path.startsWith("/api/")) return env.ASSETS.fetch(req);
    const db = env.DB;
    await db.batch([
      db.prepare("CREATE TABLE IF NOT EXISTS games (id INTEGER PRIMARY KEY, home TEXT, away TEXT, prize TEXT, kickoff TEXT, result TEXT, winner TEXT)"),
      db.prepare("CREATE TABLE IF NOT EXISTS picks (id INTEGER PRIMARY KEY, game INTEGER, name TEXT, user TEXT, pick TEXT, at TEXT, UNIQUE(game, user))")
    ]);
    const game = await db.prepare("SELECT * FROM games ORDER BY id DESC LIMIT 1").first();
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};

    if (path === "/api/game") {
      const past = await db.prepare("SELECT home, away, result, winner, winner IS NOT NULL AS won FROM games WHERE result IS NOT NULL ORDER BY id DESC LIMIT 10").all();
      const current = game && !game.result ? { home: game.home, away: game.away, prize: game.prize, kickoff: game.kickoff } : null;
      const winners = past.results.map(g => ({ match: g.home + " vs " + g.away, winner: g.winner ? g.winner.split("|")[0] : null }));
      return json({ current, winners });
    }

    if (path === "/api/leaderboard") {
      const top = await db.prepare("SELECT p.name, COUNT(*) AS points FROM picks p JOIN games g ON g.id = p.game WHERE p.pick = g.result GROUP BY p.user ORDER BY points DESC LIMIT 20").all();
      return json(top.results.map(r => ({ name: r.name.split(" ")[0], points: r.points })));
    }

    if (path === "/api/pick" && req.method === "POST") {
      if (!game || game.result || Date.now() >= Date.parse(game.kickoff)) return json({ error: "Entries are closed." }, 400);
      const name = String(body.name || "").trim().slice(0, 30);
      const user = String(body.user || "").trim().replace(/^@/, "").toLowerCase();
      if (!name || !/^[a-z0-9_]{5,32}$/.test(user) || !["home", "draw", "away"].includes(body.pick) || !body.adult)
        return json({ error: "Enter your name, Telegram username, pick, and confirm you are 18+." }, 400);
      const r = await db.prepare("INSERT OR IGNORE INTO picks (game, name, user, pick, at) VALUES (?,?,?,?,?)")
        .bind(game.id, name, user, body.pick, new Date().toISOString()).run();
      return r.meta.changes ? json({ ok: true }) : json({ error: "You have already entered this match." }, 400);
    }

    // Everything below needs your admin password
    if (!env.ADMIN_PASSWORD || req.headers.get("x-password") !== env.ADMIN_PASSWORD) return json({ error: "Wrong password." }, 401);

    if (path === "/api/admin/new" && req.method === "POST") {
      if (!body.home || !body.away || !body.prize || !Date.parse(body.kickoff)) return json({ error: "Fill every box." }, 400);
      await db.prepare("INSERT INTO games (home, away, prize, kickoff) VALUES (?,?,?,?)")
        .bind(body.home, body.away, body.prize, body.kickoff).run();
    }
    if (path === "/api/admin/result" && req.method === "POST") {
      if (!game || game.result || !["home", "draw", "away"].includes(body.result)) return json({ error: "No open game." }, 400);
      if (Date.now() < Date.parse(game.kickoff)) return json({ error: "The match has not started." }, 400);
      const w = await db.prepare("SELECT name, user FROM picks WHERE game = ? AND pick = ? ORDER BY RANDOM() LIMIT 1")
        .bind(game.id, body.result).first();
      await db.prepare("UPDATE games SET result = ?, winner = ? WHERE id = ?")
        .bind(body.result, w ? w.name.replace(/\|/g, "").split(" ")[0] + "|" + w.user : null, game.id).run();
    }
    const latest = await db.prepare("SELECT * FROM games ORDER BY id DESC LIMIT 1").first();
    const picks = latest ? (await db.prepare("SELECT name, user, pick, at FROM picks WHERE game = ? ORDER BY id").bind(latest.id).all()).results : [];
    return json({ game: latest, picks });
  }
};
