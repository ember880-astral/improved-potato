// Shoob cards client (socket.io v4 over websocket, AES-256-CTR "cryptr" payloads).
// Library + CLI. Only dependency: ws.
const crypto = require("crypto");
const WebSocket = require("ws");

const SECRET =
  "GaTSqvlqTrrWyTFTH2vcbRb7IJq9auX1hVjzN77pvBPp5fxH7OrIfos89P5zDHy82K6R2MeraytWhlT6FHP0dzn4ihL87fRkYrl65036H4hSKCXNtOKqoNLoE8xl2oOcsSZyIAkCIa6Q6LqrOQo2K0Bs3FJRrYoMTb6KkwAawwKF1QOjooFARbpefvv4ADaPWnQQrx5S5rItE5HT76bqJeNpQ1Wgvw3dhWCjmkha939kqzIOnQA9b9DnnYj6aeLdVVAviHzvq8iQZludOBwKknbOnJNOATdKQHmsbF8NmNcq";
const KEY = crypto.createHash("sha256").update(SECRET).digest(); // 32 bytes

function encrypt(text) {
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv("aes-256-ctr", KEY, iv);
  return iv.toString("hex") + Buffer.concat([c.update(text, "utf8"), c.final()]).toString("hex");
}
function decrypt(hex) {
  const iv = Buffer.from(hex.slice(0, 32), "hex");
  const d = crypto.createDecipheriv("aes-256-ctr", KEY, iv);
  return Buffer.concat([d.update(Buffer.from(hex.slice(32), "hex")), d.final()]).toString("utf8");
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

class ShoobCards {
  constructor(opts = {}) {
    this.url = opts.url || "wss://shoob.gg/socket.io/?EIO=4&transport=websocket";
    this.origin = opts.origin || "https://shoob.gg";
    this.timeout = opts.timeout || 15000;
    this.ws = null;
    this.ready = null;
    this.pending = new Map(); // response event -> {resolve, reject, timer}
    this.chain = Promise.resolve(); // serialise requests
  }

  _connect() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url, { headers: { Origin: this.origin } });
      this.ws = ws;
      let connected = false;
      const fail = err => {
        this.ready = null;
        this.ws = null;
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
        this.pending.clear();
        if (!connected) reject(err);
      };
      ws.on("error", fail);
      ws.on("close", () => fail(new Error("socket closed")));
      ws.on("message", raw => {
        const m = raw.toString();
        if (m[0] === "0") return ws.send("40");               // engine open -> join namespace
        if (m === "2") return ws.send("3");                    // ping -> pong
        if (m.startsWith("40")) { connected = true; return resolve(); }
        if (m.startsWith("41")) return ws.close();             // server dropped us
        if (m.startsWith("42")) this._onEvent(m.slice(2));
      });
    });
    return this.ready;
  }

  _onEvent(json) {
    let ev, arg;
    try { [ev, arg] = JSON.parse(json); } catch { return; }
    const p = this.pending.get(ev);
    if (!p) return; // e.g. "notloggedin"
    this.pending.delete(ev);
    clearTimeout(p.timer);
    try {
      let data = arg;
      if (arg && Array.isArray(arg.encrypted)) {
        const parts = arg.encrypted.map(decrypt);
        data = JSON.parse(parts.length === 1 ? parts[0] : parts.join(""));
      }
      p.resolve(data);
    } catch (e) { p.reject(e); }
  }

  _request(event, payload) {
    const run = async () => {
      await this._connect();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(event + "res");
          reject(new Error("timeout waiting for " + event + "res"));
        }, this.timeout);
        this.pending.set(event + "res", { resolve, reject, timer });
        const body = JSON.stringify({ encrypted: [encrypt(JSON.stringify(payload))] });
        this.ws.send("42" + JSON.stringify([event, JSON.parse(body)]));
      });
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => {});
    return next;
  }

  async listCards({ page = 1, tier = null, search = "", series = "" } = {}) {
    const res = await this._request("cardindex", { page, category: tier, search, series });
    const d = res.data || res;
    return { pagination: d.pagination, cards: d.docs || [] };
  }

  async getCard(cardid) {
    return this._request("cardview", { cardid, event: null });
  }

  async getAllCards({ tier = null, search = "", series = "", maxPages = Infinity, delayMs = 250 } = {}) {
    const all = [];
    for (let page = 1; page <= maxPages; page++) {
      const { pagination, cards } = await this.listCards({ page, tier, search, series });
      all.push(...cards);
      if (!cards.length || all.length >= pagination.dataTotal) break;
      await sleep(delayMs);
    }
    return all;
  }

  close() { if (this.ws) this.ws.close(); }

  static cardImageUrl(c, size = 400) { return `https://api.shoob.gg/site/api/cardr/${c._id}?size=${size}`; }
  static cardOriginalUrl(c) { return `https://api.shoob.gg/site/api/card/${c._id}?original=true`; }
  static cardCdnUrl(c) { return `https://cdn.shoob.gg/images/cards/${c.tier}/${c.file}`; }
}

module.exports = { ShoobCards, encrypt, decrypt, KEY };

// ---- CLI ----
if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = n => { const i = rest.indexOf("--" + n); return i >= 0 ? rest[i + 1] : undefined; };
  const tierArg = flag("tier");
  const tier = tierArg ? (/^\d$/.test(tierArg) ? Number(tierArg) : tierArg) : null;
  const api = new ShoobCards();
  (async () => {
    if (cmd === "list") {
      const { pagination, cards } = await api.listCards({ page: Number(flag("page") || 1), tier, search: flag("search") || "" });
      console.log(`total ${pagination.dataTotal}, page ${pagination.currentPage}`);
      cards.forEach(c => console.log(`${c._id}  T${c.tier}  ${c.name}  ${ShoobCards.cardImageUrl(c, 400)}`));
    } else if (cmd === "all") {
      const cards = await api.getAllCards({ tier, search: flag("search") || "" });
      const out = flag("out") || "cards.json";
      require("fs").writeFileSync(out, JSON.stringify(cards, null, 2));
      console.log(`saved ${cards.length} cards to ${out}`);
    } else if (cmd === "show") {
      console.log(JSON.stringify(await api.getCard(rest[0]), null, 2));
    } else if (cmd === "image") {
      console.log(`https://api.shoob.gg/site/api/cardr/${rest[0]}?size=${flag("size") || 400}`);
    } else {
      console.log("usage: node shoob-cards-api.js list|all|show|image [options]");
    }
  })().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => api.close());
}
