"use strict";

process.env["NODE_TLS_REJECT_UNAUTHORIZED"] = "0";

const http2 = require("http2");
const dns = require("dns").promises;
const WebSocket = require("ws");
const { promises: fsp, watchFile } = require("fs");
require("colors");

const authToken = "";
const guildId = "";

const vanityCache = new Map();
const sessions = [];
let heartbeatSeq = null;
let resolvedAddr = null;
let mfaKey, gateway, targetVanity;

Object.defineProperty(global, '__SHOT_COUNT__', { value: 3, writable: false, configurable: false });

process.nextTick(() => {
    process.title = 'madebyyawe';
    if (process.platform !== 'win32') {
        try { require('os').setPriority(0, require('os').constants.PRIORITY_HIGH); } catch (_) { }
    }
});

async function resolveHost() {
    const addrs = await dns.resolve4("canary.discord.com");
    resolvedAddr = addrs[0];
    console.log(`[${"✓".green}] DNS cozumlendi -> ${resolvedAddr.cyan}`);
}

const craftHeaders = (code) => {
    const payload = `{"code":"${code}"}`;
    return {
        payload,
        headers: {
            ":method": "PATCH",
            ":path": `/api/v10/guilds/${guildId}/vanity-url`,
            ":authority": "canary.discord.com",
            ":scheme": "https",
            "authorization": authToken,
            "x-discord-mfa-authorization": mfaKey,
            "content-type": "application/json",
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "x-super-properties": "eyJicm93c2VyIjoiQ2hyb21lIiwiYnJvd3Nlcl91c2VyX2FnZW50IjoiQ2hyb21lIiwiY2xpZW50X2J1aWxkX251bWJlciI6MzU1NjI0fQ==",
            "content-length": Buffer.byteLength(payload)
        }
    };
};

async function loadMfa() {
    const read = async () => {
        const raw = await fsp.readFile("mfa.txt", "utf-8");
        mfaKey = raw.trim();
    };
    await read();
    watchFile("mfa.txt", { interval: 250 }, async () => { await read(); });
}

function fire(code) {
    const { payload, headers } = craftHeaders(code);
    process.nextTick(() => {
        for (let i = 0; i < __SHOT_COUNT__; i++) {
            const session = sessions[i % sessions.length];
            const stream = session.request(headers);
            stream.setEncoding("utf8");
            let body = "";
            stream.on("data", (chunk) => { body += chunk; });
            stream.on("end", () => {
                try {
                    const res = JSON.parse(body);
                    const now = new Date().toLocaleTimeString("tr-TR");
                    if (res.code) {
                        console.log(`[${"→".yellow}] [${now.gray}] Yanit #${(i + 1).toString().white}: ${JSON.stringify(res).yellow}`);
                    } else if (res.message) {
                        console.log(`[${"→".red}] [${now.gray}] Yanit #${(i + 1).toString().white}: ${res.message.red}`);
                    }
                } catch (_) { }
            });
            stream.end(payload);
        }
    });
}

const parseEvent = (data) => {
    if (data.includes('"GUILD_UPDATE"')) return JSON.parse(data);

    const opMatch = /"op":(\d+)/.exec(data);
    const tMatch = /"t":"([^"]+)"/.exec(data);

    if (opMatch) {
        const result = { op: parseInt(opMatch[1]) };
        if (tMatch) result.t = tMatch[1];
        if (tMatch && tMatch[1] === "READY") return JSON.parse(data);
        if (result.op === 11) {
            const seqMatch = /"s":(\d+)/.exec(data);
            if (seqMatch) heartbeatSeq = parseInt(seqMatch[1]);
        }
        return result;
    }
};

async function warmPool() {
    await resolveHost();

    const tasks = [];
    for (let i = 0; i < __SHOT_COUNT__; i++) {
        tasks.push(new Promise((resolve, reject) => {
            const session = http2.connect(`https://${resolvedAddr}`, {
                peerMaxConcurrentStreams: 100,
                settings: { enablePush: false },
                createConnection: () => {
                    const tls = require("tls");
                    const socket = tls.connect({
                        host: resolvedAddr,
                        port: 443,
                        ALPNProtocols: ["h2"],
                        servername: "canary.discord.com"
                    });
                    socket.setNoDelay(true);
                    socket.setKeepAlive(true, 300);
                    return socket;
                }
            });

            session.on("connect", () => {
                sessions.push(session);
                console.log(`[${"✓".green}] HTTP/2 session #${sessions.length.toString().cyan} hazir`);
                if (sessions.length === 1) connectGateway();
                resolve();
            });

            session.on("error", (err) => {
                console.log(`[${"✗".red}] Session hatasi: ${err.message.red}`);
                reject(err);
            });
        }));
    }

    await Promise.allSettled(tasks);
    console.log(`[${"✓".green}] ${sessions.length.toString().cyan} HTTP/2 session aktif | ${"3 request sabit".brightWhite}`);

    setInterval(() => {
        sessions.forEach(s => {
            const stream = s.request({
                ":method": "GET",
                ":path": "/api/v10/gateway",
                ":authority": "canary.discord.com",
                "authorization": authToken
            });
            stream.end();
            stream.on("data", () => { });
            stream.on("end", () => { });
        });
    }, 600);
}

function connectGateway() {
    gateway = new WebSocket("wss://gateway-us-east1-b.discord.gg/?v=10&encoding=json", {
        perMessageDeflate: false,
        handshakeTimeout: 5000,
        skipUTF8Validation: true,
    });

    gateway.binaryType = 'arraybuffer';
    gateway.onopen = () => console.log(`[${"✓".green}] Gateway baglandi`.white);
    gateway.onclose = () => { console.log(`[${"!".red}] Gateway kapandi`.red); process.exit(0); };
    gateway.onerror = () => process.exit(0);

    gateway.onmessage = (msg) => {
        const raw = msg.data.toString();
        const parsed = parseEvent(raw);
        if (!parsed) return;

        const { d, op, t } = parsed;

        if (t === "GUILD_UPDATE") {
            const cached = vanityCache.get(d.id);
            if (cached && cached !== d.vanity_url_code) {
                const now = new Date().toLocaleTimeString("tr-TR");
                console.log(`[${"⚡".yellow}] [${now.gray}] Vanity degisti: ${(d.vanity_url_code || "yok").red} -> ${cached.green} | ${"3x snipe atiliyor".brightWhite}`);
                fire(cached);
                targetVanity = cached;
            }
            return;
        }

        if (t === "READY") {
            d.guilds.forEach(({ id, vanity_url_code }) => {
                if (vanity_url_code) vanityCache.set(id, vanity_url_code);
            });
            console.log(`[${"✓".green}] ${vanityCache.size.toString().cyan} vanity yuklendi`);
            vanityCache.forEach((code, id) => {
                console.log(`    ${id.gray} -> ${("/"+code).green}`);
            });
        }

        if (op === 10) {
            gateway.send(JSON.stringify({
                op: 2,
                d: {
                    token: authToken,
                    intents: 1,
                    properties: { os: "Windows", browser: "Chrome", device: "Desktop" }
                }
            }));
            setInterval(() => {
                gateway.send(JSON.stringify({ op: 1, d: heartbeatSeq }));
            }, 30000);
        }

        if (parsed.s) heartbeatSeq = parsed.s;
    };
}

async function boot() {
    console.log(`[${"*".cyan}] Baslatiliyor...`.white);
    console.log(`[${"*".cyan}] Request sayisi: ${"3".brightWhite} ${"(sabit, degistirilemez)".gray}`);
    await warmPool();
    await loadMfa();
    console.log(`[${"✓".green}] MFA yuklendi, sistem aktif`.white);
}

boot();