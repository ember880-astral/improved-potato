const express = require("express");
const path = require("path");

let ShoobCards;
try {
  ({ ShoobCards } = require("./shoob-cards-api.js"));
} catch (e) {
  console.error("Missing ./shoob-cards-api.js — copy your client file next to server.js.");
  process.exit(1);
}

const app = express();
const api = new ShoobCards(); // one warm instance, reused across requests

// small in-memory cache so repeat views don't hit the upstream (cards change rarely)
const TTL = 60 * 60 * 1000;
const cache = new Map();
const MAX_CACHE = 500;

app.get("/api/shoob-cards", async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const tierRaw = String(req.query.tier || "");
  const tier = /^[1-6]$/.test(tierRaw) ? Number(tierRaw) : tierRaw === "S" ? "S" : null;
  const search = String(req.query.search || "").slice(0, 80);

  const key = JSON.stringify([page, tier, search.toLowerCase()]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return res.json(hit.v);

  try {
    const { pagination, cards } = await api.listCards({ page, tier, search });
    const v = {
      total: pagination.dataTotal,
      cards: cards.map(c => ({
        id: c._id,
        name: c.name,
        tier: c.tier,
        series: c.category && c.category[0],
        image: ShoobCards.cardImageUrl(c, 400),
      })),
    };
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(key, { t: Date.now(), v });
    res.set("Cache-Control", "public, max-age=300");
    res.json(v);
  } catch (e) {
    console.error("upstream error:", e.message);
    res.status(502).json({ error: "Card source unavailable" });
  }
});

app.get("/healthz", (_req, res) => res.send("ok"));
app.use(express.static(path.join(__dirname, "public")));

const port = process.env.PORT || 3000;
app.listen(port, () => console.log("Card gallery on :" + port));
