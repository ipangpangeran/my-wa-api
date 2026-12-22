require('dotenv').config();
const puppeteer = require('puppeteer');
const API_KEY = process.env.API_KEY || 'ipang-super-secret-key-123456';

// === Helper Pembersih Noise Metadata Dynatrace ===
function cleanDetails(detailsText) {
    if (!detailsText) return '-';
    const lines = detailsText.split(String.fromCharCode(10));
    const filtered = lines.filter(line => {
        const trimmed = line.trim();
        if (trimmed.startsWith('Source:') ||
            trimmed.startsWith('dt.') ||
            trimmed.startsWith('k8s.') ||
            trimmed.includes('dt.entity.') ||
            trimmed.includes('k8s.')) {
            return false;
        }
        return true;
    });
    return filtered.join(String.fromCharCode(10)).replace(new RegExp('\n{3,}', 'g'), '\n\n').trim();
}

// === Helper Pencarian Grup Safe ===
function findGroup(chats, groupName) {
    if (!groupName || !chats) return null;
    const target = groupName.toLowerCase().trim();
    return chats.find(chat =>
        chat.isGroup && (
            (chat.name && chat.name.toLowerCase().includes(target)) ||
            (chat.id && chat.id._serialized === groupName)
        )
    );
}

const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const express = require('express');
const app = express();
const port = 3000;

const fs = require('fs');

const path = require('path');

// === Pastikan struktur folder log ===
const LOG_DIR = path.join(__dirname, 'logs');
const ARCHIVE_DIR = path.join(LOG_DIR, 'archive');
const ACTIVE_LOG = path.join(LOG_DIR, 'dynatrace_alerts.csv');

if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR);
if (!fs.existsSync(ARCHIVE_DIR)) fs.mkdirSync(ARCHIVE_DIR);

// === Fungsi logging utama ===
function logAlertData(data) {
    const timestamp = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    if (!fs.existsSync(ACTIVE_LOG)) {
        fs.writeFileSync(ACTIVE_LOG, 'Tanggal,Title,State,Severity,Impact,Entities\n');
    }
    const logEntry = `${timestamp},"${data.title}","${data.state}","${data.severity}","${data.impact}","${data.entities}"\n`;
    fs.appendFileSync(ACTIVE_LOG, logEntry);
}

// === Route GET /send-group-report ===
app.get('/send-group-report', async (req, res) => {
    try {
        const yesterday = new Date(Date.now() - 86400000);
        const dateStr = yesterday.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
        const archiveName = `dynatrace_${yesterday.getFullYear()}-${String(yesterday.getMonth()+1).padStart(2,'0')}-${String(yesterday.getDate()).padStart(2,'0')}.csv`;
        const archivePath = path.join(ARCHIVE_DIR, archiveName);

        if (!fs.existsSync(ACTIVE_LOG)) {
            return res.status(200).send("Tidak ada file log aktif untuk dirotasi.");
        }

        const logs = fs.readFileSync(ACTIVE_LOG, 'utf8').trim().split('\n').slice(1);
        const yesterdayLogs = logs.filter(line => line.startsWith(dateStr));

        if (yesterdayLogs.length === 0) {
            return res.status(200).send(`Tidak ada alert untuk tanggal ${dateStr}.`);
        }

        // Simpan arsip
        const header = 'Tanggal,Title,State,Severity,Impact,Entities\n';
        fs.writeFileSync(archivePath, header + yesterdayLogs.join('\n') + '\n');

        // Buat rekap ringkas
        const summary = {};
        for (const line of yesterdayLogs) {
            const parts = line.split(',');
            if (parts.length < 6) continue;
            const title = parts[2].replace(/(^"|"$)/g, '').trim();
            const impact = parts[5].replace(/(^"|"$)/g, '').trim();
            if (!summary[title]) summary[title] = { count: 0, impact };
            summary[title].count += 1;
        }

        // Format teks laporan
        let reportText = `📊 *Dynatrace Daily Report*\nTanggal: ${dateStr}\n━━━━━━━━━━━━━━━\n`;
        reportText += "```\n";
        const headerTxt = `Alert Type`.padEnd(35) + " | " +
                          `Occ`.padStart(3) + " | " +
                          `Impact`.padEnd(15) + "\n" +
                          "-".repeat(35) + "-+-" + "-".repeat(5) + "-+-" + "-".repeat(15) + "\n";
        reportText += headerTxt;
        for (const [title, data] of Object.entries(summary)) {
            const row = title.padEnd(35).slice(0, 35) + " | " +
                        String(data.count).padStart(3) + " | " +
                        data.impact.padEnd(15) + "\n";
            reportText += row;
        }
        reportText += "```\n";
        reportText += `━━━━━━━━━━━━━━━\nTotal Alerts: ${yesterdayLogs.length}`;

        // Kirim ke grup WA
        const groupName = "[BOT] ALERT DYNATRACE WONDR";
        const chats = await client.getChats();
        const group = findGroup(chats, groupName);
        if (group) {
            await client.sendMessage(group.id._serialized, Buffer.from(reportText, 'utf8').toString());
            console.log(`Laporan ${dateStr} terkirim ke grup: ${group.name}`);
        } else {
            console.log("Grup tidak ditemukan:", groupName);
        }

        // Reset log aktif
        fs.writeFileSync(ACTIVE_LOG, 'Tanggal,Title,State,Severity,Impact,Entities\n');
        console.log("File log harian direset.");
        res.status(200).send(`Report tanggal ${dateStr} berhasil dikirim & log dirotasi.`);
    } catch (err) {
        console.error("Gagal membuat laporan harian:", err);
        res.status(500).send("Gagal membuat laporan harian.");
    }
});

let client;
let clientReadyPromise;

const WEB_VERSION_CACHE = {
    type: 'remote',
    remotePath: 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.3000.1054445547-alpha.html',
};

client = new Client({
    authStrategy: new LocalAuth(),
    webVersionCache: WEB_VERSION_CACHE,

    puppeteer: {
    headless: true,
    executablePath: '/home/appuser/.cache/puppeteer/chrome/linux-148.0.7778.97/chrome-linux64/chrome',
    args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu'
    ]
    }
});

client.on('qr', (qr) => {
    console.log('QR RECEIVED');
    qrcode.generate(qr, { small: true });
});

clientReadyPromise = new Promise((resolve, reject) => {
    client.on('ready', () => {
        console.log('Client is ready!');
        setTimeout(() => {
            console.log("Client sudah siap digunakan untuk API call.");
            resolve(client);
        }, 3000);
    });

    client.on('auth_failure', (msg) => {
        console.error("Auth failure:", msg);
        reject(new Error("Auth failure"));
    });

    client.on('disconnected', async (reason) => {
		console.error("Client disconnected:", reason);
	
		try {
			if (reason === 'LOGOUT') {
				console.log("Session logout terdeteksi — menghapus cache LocalAuth...");
				const sessionPath = './.wwebjs_auth';
				if (fs.existsSync(sessionPath)) {
					fs.rmSync(sessionPath, { recursive: true, force: true });
					console.log("Cache LocalAuth dihapus.");
				}
			}
	
			console.log("Membuat ulang instance client baru...");
			client = new Client({ authStrategy: new LocalAuth(), webVersionCache: WEB_VERSION_CACHE, puppeteer: { headless: true, executablePath: puppeteer.executablePath(), args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] } });
			client.initialize();
		} catch (err) {
			console.error("Gagal reinitialize client:", err);
		}
	
		reject(new Error("Disconnected, trying to reinitialize..."));
	});

});

client.initialize().catch((err) => console.error('Gagal inisialisasi client:', err));

app.use(express.json());

// === Middleware Validasi API Key ===
const apiKeyMiddleware = (req, res, next) => {
    const providedKey =
        req.headers['x-api-key'] ||
        req.query.api_key ||
        (req.body && req.body.api_key) ||
        (req.headers['authorization'] ? req.headers['authorization'].replace('Bearer ', '').trim() : null);

    if (!providedKey || providedKey !== API_KEY) {
        return res.status(401).json({
            status: false,
            message: 'Unauthorized: Invalid or missing API Key'
        });
    }

    next();
};

app.use(apiKeyMiddleware);

function formatNumber(number) {
    if (number.startsWith("0")) {
        return "62" + number.slice(1);
    }
    return number;
}

app.use((req, res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    next();
});


app.post('/send', async (req, res) => {
    const { number, message } = req.body;

    try {
        const client = await clientReadyPromise;

        if (!number || !message) {
            return res.status(400).send('Number & message wajib diisi!');
        }

        const formattedNumber = formatNumber(number);
        console.log("Mencoba kirim pesan ke:", formattedNumber);

        const numberId = await client.getNumberId(formattedNumber);
        if (!numberId) {
            console.log("Nomor tidak ditemukan di WhatsApp:", formattedNumber);
            return res.status(404).send('Nomor tidak ditemukan di WhatsApp.');
        }

        // await client.sendMessage(numberId._serialized, message);
        await client.sendMessage(numberId._serialized, message, { sendSeen: false });
        console.log("Pesan berhasil dikirim ke:", formattedNumber);
        res.send('Pesan berhasil dikirim!');
    } catch (err) {
        console.error("Error kirim pesan:", err);
        res.status(500).send('Gagal kirim pesan.');
    }
});


app.post('/webhook-dynatrace', async (req, res) => {
    const { groupName, state, title, severity, impact, entity, details } = req.body;

    try {
        if (!groupName) {
            return res.status(400).send('Group name wajib diisi!');
        }

        // ==========================================
        // 1. PENCATATAN LOG KE ACTIVE_LOG (FORMAT ASLI)
        // ==========================================
        try {
            if (typeof ACTIVE_LOG !== 'undefined') {
                if (!fs.existsSync(ACTIVE_LOG)) {
                    fs.writeFileSync(ACTIVE_LOG, 'Tanggal,Title,State,Severity,Impact,Entities\n');
                }

                const now = new Date();
                const dateStr = now.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
                const timeStr = now.toLocaleTimeString('id-ID', { 
                    timeZone: 'Asia/Jakarta', 
                    hour12: false 
                }).replace(/:/g, '.');

                const esc = (val) => `"${String(val || '-').replace(/"/g, '""').trim()}"`;
                
                const logLine = `${dateStr}, ${timeStr},${esc(title)},${esc(state || 'OPEN')},${esc(severity)},${esc(impact)},${esc(entity)}\n`;

                fs.appendFileSync(ACTIVE_LOG, logLine, 'utf8');
                console.log(`[LOG] Alert dicatat ke ${ACTIVE_LOG}`);
            }
        } catch (logErr) {
            console.error('Gagal mencatat alert ke ACTIVE_LOG:', logErr);
        }

        // ==========================================
        // FILTER: DAFTAR ALERT YANG TIDAK DIKIRIM KE WA
        // ==========================================
        const ignoredAlertTitles = [
            'Monitoring not available'
        ];

        const isIgnored = ignoredAlertTitles.some(t => 
            (title || '').trim().toLowerCase() === t.toLowerCase()
        );

        if (isIgnored) {
            console.log(`[IGNORED] Alert "${title}" dilewati (tidak dikirim ke WA).`);
            return res.status(200).send(`Alert "${title}" diabaikan dari pengiriman WhatsApp.`);
        }

        // ==========================================
        // 2. PROSES KIRIM PESAN KE WHATSAPP
        // ==========================================
        const client = await clientReadyPromise;
        const chats = await client.getChats();
        const group = findGroup(chats, groupName);

        if (!group) {
            console.log('Grup tidak ditemukan:', groupName);
            return res.status(404).send('Group tidak ditemukan.');
        }

        const ICON_ALERT  = '\u{1F6A8}'; // 🚨
        const ICON_CHECK  = '\u2705';    // ✅
        const ICON_CLOCK  = '\u{1F552}'; // 🕒
        const ICON_LINK   = '\u{1F517}'; // 🔗
        const ICON_INFO   = '\u{1F4CB}'; // 📋
        const ICON_SEARCH = '\u{1F50D}'; // 🔍
        const DIVIDER     = '\u2501'.repeat(25); // ━━━━━━━━━━━━━━━━━━━━━━━━━

        const pad = (str, len = 10) => str.padEnd(len, ' ');

        const isResolved = (state || '').toUpperCase() === 'RESOLVED';
        let formattedMessage = '';

        if (isResolved) {
            const resolvedInfo = [
                '```',
                `${pad('Title')}:${title || '-'}`,
                `${pad('State')}:${state || 'RESOLVED'}`,
                `${pad('Severity')}:${severity || '-'}`,
                `${pad('Impact')}:${impact || '-'}`,
                `${pad('Entities')}:${entity || '-'}`,
                '```'
            ].join('\n');

            formattedMessage = [
                `${ICON_CHECK} *DYNATRACE PROBLEM RESOLVED*`,
                DIVIDER,
                resolvedInfo,
                DIVIDER,
                `${ICON_CLOCK} *Resolved at:*${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`
            ].join('\n');
        } else {
            // Ekstrak Link Dynatrace
            const urlMatch = (details || '').match(/https?:\/\/[^\s]+/);
            const dynatraceUrl = urlMatch ? urlMatch[0] : null;

            // Bersihkan link
            let cleanDetails = (details || '').replace(/https?:\/\/[^\s]+/, '').trim();

            // Ekstrak timestamp deteksi
            const detectedAtMatch = cleanDetails.match(/Problem detected at:\s*([^\n]+)/i);
            const detectedAtTime = detectedAtMatch ? detectedAtMatch[1].trim() : '';

            // Ekstrak Root cause (abaikan jika boilerplate generik)
            let rootCauseSection = '';
            if (/Root cause/i.test(cleanDetails)) {
                const parts = cleanDetails.split(/Root cause/i);
                const rcContent = parts[1] ? parts[1].trim().split('\n\n')[0] : '';
                const isGenericMessage = /Based on our dependency analysis/i.test(rcContent);

                if (rcContent && !isGenericMessage) {
                    rootCauseSection = `${ICON_SEARCH} *Root Cause:*\n\`\`\`\n${rcContent}\n\`\`\``;
                }
            }

            // Ekstrak cuplikan utama
            let bodyText = cleanDetails
                .replace(/OPEN Problem[^\n]+\n?/gi, '')
                .replace(/Problem detected at:[^\n]+\n?/gi, '')
                .replace(/\d+ impacted (service|services|entities)[^\n]*\n?/gi, '')
                .trim();

            let firstImpactBlock = bodyText.split(/Root cause/i)[0].trim();
            const serviceBlocks = firstImpactBlock.split(/(?=Web service|Database service|Web request service)/gi);
            let rawImpact = (serviceBlocks[0] || '').trim();

            // Filter metrik & kubernetes tags
            let metricLines = [];
            let k8sLines = [];

            rawImpact.split('\n').forEach(line => {
                const trimmed = line.trim();
                if (!trimmed) return;

                if (/^(Web service|Database service|Web request service)/i.test(trimmed)) return;
                if (/^Service method:/i.test(trimmed)) return;
                if (/^dt\.entity\./i.test(trimmed)) return;
                if (/^k8s\.(cluster\.uid|workload\.kind):/i.test(trimmed)) return;

                if (/^k8s\.(cluster\.name|namespace\.name|workload\.name):/i.test(trimmed)) {
                    k8sLines.push(trimmed);
                } else {
                    metricLines.push(trimmed);
                }
            });

            let finalDetailParts = [];
            if (metricLines.length > 0) finalDetailParts.push(metricLines.join('\n'));
            if (k8sLines.length > 0) finalDetailParts.push(k8sLines.join('\n'));
            let primaryImpact = finalDetailParts.join('\n\n');

            const impactedCountMatch = cleanDetails.match(/(\d+)\s+impacted\s+(services|entities)/i);
            const totalImpacted = impactedCountMatch ? parseInt(impactedCountMatch[1], 10) : 1;
            let additionalNote = '';
            if (totalImpacted > 1) {
                additionalNote = `\n_...dan ${totalImpacted - 1} service/entitas lainnya terdampak._`;
            }

            // Info Box Monospace
            const infoLines = [
                '```',
                `${pad('Title')}:${title || '-'}`,
                `${pad('State')}:${state || 'OPEN'}`,
                `${pad('Severity')}:${severity || '-'}`,
                `${pad('Impact')}:${impact || '-'}`,
                `${pad('Entities')}:${entity || '-'}`
            ];

            if (detectedAtTime) {
                infoLines.push(`${pad('Detected')}:${detectedAtTime}`);
            }
            infoLines.push('```');

            const messageParts = [
                `${ICON_ALERT} *DYNATRACE PROBLEM DETECTED*`,
                DIVIDER,
                infoLines.join('\n'),
                DIVIDER
            ];

            if (primaryImpact) {
                messageParts.push(`${ICON_INFO} *Detail Incident:*`, `\`\`\`\n${primaryImpact}\n\`\`\``);
            }

            if (additionalNote) {
                messageParts.push(additionalNote);
            }

            if (rootCauseSection) {
                messageParts.push('', rootCauseSection);
            }

            if (dynatraceUrl) {
                messageParts.push(DIVIDER, `${ICON_LINK} *Dynatrace URL:*\n${dynatraceUrl}`);
            }

            formattedMessage = messageParts.join('\n');
        }

        console.log('Mengirim alert Dynatrace ke grup:', group.name);
        await client.sendMessage(group.id._serialized, formattedMessage, { sendSeen: false });

        res.send(`Alert Dynatrace berhasil dikirim ke grup ${group.name}!`);
    } catch (err) {
        console.error('Error kirim alert Dynatrace:', err);
        res.status(500).send('Gagal kirim alert ke grup.');
    }
});


app.post('/send-group', async (req, res) => {
    const { groupName, message } = req.body;

    try {
        const client = await clientReadyPromise;

        if (!groupName || !message) {
            return res.status(400).send('Group name & message wajib diisi!');
        }

        const chats = await client.getChats();
        const group = findGroup(chats, groupName);

        if (!group) {
            console.log('Grup tidak ditemukan:', groupName);
            return res.status(404).send('Group tidak ditemukan.');
        }

        console.log('Mengirim pesan ke grup:', group.name, group.id._serialized);
        await client.sendMessage(group.id._serialized, message, { sendSeen: false });

        res.send(`Pesan berhasil dikirim ke grup ${group.name}!`);
    } catch (err) {
        console.error('Error kirim ke grup:', err);
        res.status(500).send('Gagal kirim pesan ke grup.');
    }
});

const ipLookupTable = {
    "EDCWEBDC": "192.168.97.68",
    "EDCTMSDC": "192.168.116.158",
    "EDCAUTDC": "192.168.116.159",
    "EDCDBDC": "192.168.118.174"
    // Tambahkan host lain di sini
};

function extractHostname(message) {
    const hostRegex = /Host:\s*(\S+)/; 
    const match = message.match(hostRegex);
    return match ? match[1] : null;
}

app.post('/send-group-kibana', async (req, res) => {
    let { groupName, message } = req.body;

    try {
        const client = await clientReadyPromise;

        if (!groupName || !message) {
            return res.status(400).send('Group name & message wajib diisi!');
        }

        // --- START LOGIC PENAMBAHAN IP ---

        // 1. Ekstrak Hostname dari pesan
        const hostname = extractHostname(message);
        let ipAddress = null;

        if (hostname) {
            // 2. Cari IP di tabel lookup
            ipAddress = ipLookupTable[hostname];
        }

        // 3. Modifikasi Pesan jika IP ditemukan
        if (ipAddress) {
            const unicodeGlobe = '\uD83C\uDF10'; // ??
            const unicodeDesktop = '\uD83D\uDCBB'; // ??
            
            const hostLineToMatch = `Host: ${hostname}`;
            
            const hostLineRegex = new RegExp(`.*?(Host: ${hostname})`, 'i');
            
            const ipLine = `${unicodeGlobe} IP: ${ipAddress}`;

            const originalHostLine = new RegExp(`[^\n]*Host: ${hostname}`, 'i'); 
            
            const replacementString = `${unicodeDesktop} Host: ${hostname}\n${ipLine}`;
            
            message = message.replace(originalHostLine, replacementString);
            
            console.log(`IP ditemukan untuk ${hostname}: ${ipAddress}. Pesan dimodifikasi.`);
        } else {
            console.log(`Hostname (${hostname || 'Tidak terdeteksi'}) tidak ditemukan di tabel IP lookup.`);
        }

        // --- END LOGIC PENAMBAHAN IP ---

        const chats = await client.getChats();

        const group = chats.find(chat =>
            chat.isGroup && chat.name.toLowerCase().includes(groupName.toLowerCase())
        );

        if (!group) {
            console.log("Grup tidak ditemukan:", groupName);
            return res.status(404).send('Group tidak ditemukan.');
        }

        console.log("Mengirim pesan ke grup:", group.name, group.id._serialized);
        // await client.sendMessage(group.id._serialized, message);
        await client.sendMessage(group.id._serialized, message, { sendSeen: false });

        res.send(`Pesan berhasil dikirim ke grup ${group.name}!`);
    } catch (err) {
        console.error("Error kirim ke grup:", err);
        res.status(500).send('Gagal kirim pesan ke grup.');
    }
});


app.post('/send-group-alert', async (req, res) => {
    try {
        const client = await clientReadyPromise;

        let { groupName, state, title, severity, impact, entity, details, url, message } = req.body;
        const cleanedDetails = cleanDetails(details);

        // ==== Validasi dasar ====
        if (!groupName) {
            return res.status(400).send('Group name wajib diisi!');
        }

        // ==== Bentuk pesan otomatis kalau tidak ada field "message" ====
        let finalMessage = message ? cleanDetails(message) : null;

        if (!finalMessage && state && title) {
            const upperState = state.toUpperCase();

            if (upperState === 'OPEN') {
                finalMessage =
                    `🚨 *Dynatrace Problem Detected*\n` +
                    `━━━━━━━━━━━━━━━\n` +
                    `*Title:* ${title}\n` +
                    `*State:* ${state}\n` +
                    `*Severity:* ${severity}\n` +
                    `*Impact:* ${impact}\n` +
                    `*Entities:* ${entity}\n` +
                    `━━━━━━━━━━━━━━━\n` +
                    `📋 *Details:*\n${cleanedDetails || '-'}\n` +
                    `━━━━━━━━━━━━━━━\n`;
            } else if (upperState === 'RESOLVED' || upperState === 'CLOSED') {
                finalMessage =
                    `✅ *Problem Resolved*\n` +
                    `━━━━━━━━━━━━━━━\n` +
                    `*Title:* ${title}\n` +
                    `*State:* ${state}\n` +
                    `*Severity:* ${severity}\n` +
                    `*Impact:* ${impact}\n` +
                    `*Entities:* ${entity}\n` +
                    `━━━━━━━━━━━━━━━\n` +
                    `🕒 *Resolved at:* ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}\n`;
            } else {
                finalMessage =
                    `ℹ️ *Dynatrace Notification*\n` +
                    `━━━━━━━━━━━━━━━\n` +
                    `*Title:* ${title}\n` +
                    `*State:* ${state}\n` +
                    `*Severity:* ${severity}\n` +
                    `*Impact:* ${impact}\n` +
                    `*Entities:* ${entity}\n` +
                    `━━━━━━━━━━━━━━━\n`;
            }
        }

        // ==== Logging ke CSV ====
        const alertData = {
            title: title || '-',
            state: state || '-',
            severity: severity || '-',
            impact: impact || '-',
            entities: entity || '-'
        };
        logAlertData(alertData);

        // ==== Kirim ke grup WhatsApp ====
        const chats = await client.getChats();
        const group = chats.find(
            chat => chat.isGroup && chat.name.toLowerCase().includes(groupName.toLowerCase())
        );

        if (!group) {
            console.log("Grup tidak ditemukan:", groupName);
            return res.status(404).send('Group tidak ditemukan.');
        }

        console.log("Mengirim pesan ke grup:", group.name, group.id._serialized);
        // await client.sendMessage(group.id._serialized, finalMessage);
        await client.sendMessage(group.id._serialized, finalMessage, { sendSeen: false });

        res.send(`Pesan berhasil dikirim ke grup ${group.name}!`);
    } catch (err) {
        console.error("Error kirim ke grup:", err.message);
        res.status(500).send(`Gagal kirim pesan ke grup. Status client: ${err.message}`);
    }
});

app.listen(port, '0.0.0.0', () => {
    console.log(`API berjalan di http://localhost:${port}`);
});
