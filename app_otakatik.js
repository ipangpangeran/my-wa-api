const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const express = require('express');
const app = express();
const port = 3000;

// ?? Tambahkan modul 'fs' untuk File System (Logging)
const fs = require('fs');

let client;
let clientReadyPromise;

// ======================================================
// 1. FUNGSI UTILITIES BARU (Logging & Parsing)
// ======================================================

// Fungsi untuk mencatat data alert ke file CSV
function logAlertData(data) {
    const timestamp = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });

    const logEntry = `${timestamp},"${data.title}","${data.state}","${data.severity}","${data.impact}","${data.entities}"\n`;

    fs.appendFileSync('dynatrace_alerts.csv', logEntry, (err) => {
        if (err) console.error("Gagal menulis log:", err);
    });
}

const logFilePath = 'dynatrace_alerts.csv';
if (!fs.existsSync(logFilePath) || fs.readFileSync(logFilePath, 'utf8').trim() === '') {
    console.log("Membuat header untuk file log CSV.");
    // ?? Perbarui Header
    fs.writeFileSync(logFilePath, "Tanggal,Title,State,Severity,Impact,Entities\n");
}

// Fungsi untuk mengurai teks pesan Dynatrace menjadi data terstruktur
function extractDynatraceData(text) {
    const data = {};

    // Regex untuk menangkap teks setelah Title/State/Severity/Impact sampai ke baris baru
    const titleMatch = text.match(/Title:\s*(.*?)\n/i);
    const stateMatch = text.match(/State:\s*(.*?)\n/i);
    const severityMatch = text.match(/Severity:\s*(.*?)\n/i);
    const impactMatch = text.match(/Impact:\s*(.*?)\n/i);

    // Regex khusus untuk Entities, bisa berupa nama entitas atau angka.
    // Kita akan ambil teks setelah Entities: sampai baris baru
    const entitiesMatch = text.match(/Entities:\s*(.*?)\n/i);

    if (titleMatch && stateMatch && severityMatch) {

        // Fungsi utilitas untuk membersihkan string (menghilangkan *, newline, dan spasi ekstra)
        const cleanValue = (val) => val ? val.trim().replace(/[\*\r\n]/g, '').trim() : '';

        data.title = cleanValue(titleMatch[1]);
        data.state = cleanValue(stateMatch[1]);
        data.severity = cleanValue(severityMatch[1]);
        data.impact = cleanValue(impactMatch ? impactMatch[1] : 'N/A');

        // Untuk Entities, kita masukkan seluruh teks yang ditangkap
        data.entities = cleanValue(entitiesMatch ? entitiesMatch[1] : 'N/A');

        return data;
    }
    return null;
}

// Helper: format nomor
function formatNumber(number) {
    // Menambahkan '62' jika diawali '0'
    if (number.startsWith("0")) {
        return "62" + number.slice(1);
    }
    // Menambahkan suffix '@c.us' jika belum ada (opsional, tapi bagus untuk konsistensi)
    if (!number.includes('@')) {
        return number + '@c.us';
    }
    return number;
}

// ======================================================
// 2. LOGIKA KLIEN WHATSAPP DENGAN AUTO-REINITIALIZE
// ======================================================

function setupClientListeners(clientInstance, resolve, reject) {

    // Hapus listener lama jika ada (untuk menghindari duplikasi saat re-initialize)
    clientInstance.removeAllListeners('qr');
    clientInstance.removeAllListeners('ready');
    clientInstance.removeAllListeners('auth_failure');
    clientInstance.removeAllListeners('disconnected');

    clientInstance.on('qr', (qr) => {
        console.log('QR RECEIVED');
        qrcode.generate(qr, { small: true });
    });

    clientInstance.on('ready', () => {
        console.log('Client is ready!');
        console.log("Client sudah siap digunakan untuk API call.");
        resolve(clientInstance);
    });

    clientInstance.on('auth_failure', (msg) => {
        console.error("Auth failure:", msg);
        // Penting: reject promise agar API call gagal
        reject(new Error("Auth failure"));
    });

    clientInstance.on('disconnected', (reason) => {
        console.error("Client disconnected:", reason);

        // ?? Solusi Auto-Reinitialize

        // 1. Buat promise baru untuk siklus koneksi selanjutnya
        clientReadyPromise = new Promise((res, rej) => {
            setupClientListeners(clientInstance, res, rej);
        });

        // 2. Lakukan inisialisasi ulang
        console.log("Mencoba inisialisasi ulang client...");
        clientInstance.initialize();

        // 3. Tolak promise yang sedang berjalan agar semua API call menunggu promise baru
        reject(new Error("Client Disconnected - Reinitializing, please wait."));
    });
}


client = new Client({
    authStrategy: new LocalAuth(),
});

// Inisialisasi Awal
clientReadyPromise = new Promise((resolve, reject) => {
    setupClientListeners(client, resolve, reject);
});

client.initialize();


// ======================================================
// 3. EXPRESS JS SERVER
// ======================================================

app.use(express.json());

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

        await client.sendMessage(numberId._serialized, message);
        console.log("Pesan berhasil dikirim ke:", formattedNumber);
        res.send('Pesan berhasil dikirim!');
    } catch (err) {
        console.error("Error kirim pesan:", err.message);
        // Memberikan pesan error yang lebih informatif ke pengguna
        res.status(500).send(`Gagal kirim pesan. Status client: ${err.message}`);
    }
});

app.post('/send-group', async (req, res) => {
    const { groupName, message } = req.body;

    try {
        const client = await clientReadyPromise; // tunggu sampai client benar-benar siap

        if (!groupName || !message) {
            return res.status(400).send('Group name & message wajib diisi!');
        }

        // ?? LOGGING DATA ALERT SEBELUM KIRIM PESAN
        const alertData = extractDynatraceData(message);

		if (alertData) {
			logAlertData(alertData);
			console.log("Data alert berhasil di-log ke dynatrace_alerts.csv");
		
			// === Tentukan template pesan berdasarkan state ===
			let finalMessage = '';
		
			if (alertData.state.toUpperCase() === 'OPEN') {
				finalMessage =
					`?? *Dynatrace Problem Detected*\n` +
					`???????????????\n` +
					`*Title:* ${alertData.title}\n` +
					`*State:* ${alertData.state}\n` +
					`*Severity:* ${alertData.severity}\n` +
					`*Impact:* ${alertData.impact}\n` +
					`*Entities:* ${alertData.entities}\n` +
					`???????????????\n` +
					`?? *Details:*\n${message.match(/Details:\s*([\s\S]*)/i)?.[1]?.trim() || '-'}\n` +
					`???????????????\n` +
					`?? ${message.match(/URL:\s*(.*?)\n/i)?.[1] || ''}`;
			} else if (alertData.state.toUpperCase() === 'RESOLVED' || alertData.state.toUpperCase() === 'CLOSED') {
				finalMessage =
					`? *Problem Resolved*\n` +
					`???????????????\n` +
					`*Title:* ${alertData.title}\n` +
					`*State:* ${alertData.state}\n` +
					`*Severity:* ${alertData.severity}\n` +
					`*Impact:* ${alertData.impact}\n` +
					`*Entities:* ${alertData.entities}\n` +
					`???????????????\n` +
					`?? *Resolved at:* ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`;
			} else {
				// Default jika tidak terdeteksi
				finalMessage = message;
			}
		
			// Ganti isi message dengan versi final
			req.body.message = finalMessage;
		}
        // ?? Selesai logging

        const chats = await client.getChats();

        // cari grup (case-insensitive + partial match)
        const group = chats.find(chat =>
            chat.isGroup && chat.name.toLowerCase().includes(groupName.toLowerCase())
        );

        if (!group) {
            console.log("Grup tidak ditemukan:", groupName);
            return res.status(404).send('Group tidak ditemukan.');
        }

        console.log("Mengirim pesan ke grup:", group.name, group.id._serialized);
        await client.sendMessage(group.id._serialized, message);

        res.send(`Pesan berhasil dikirim ke grup ${group.name}!`);
    } catch (err) {
        console.error("Error kirim ke grup:", err.message);
        // Memberikan pesan error yang lebih informatif ke pengguna
        res.status(500).send(`Gagal kirim pesan ke grup. Status client: ${err.message}`);
    }
});


app.get('/daily-report', async (req, res) => {
    const { groupName } = req.query;
    const client = await clientReadyPromise;

    try {
        const csvData = fs.readFileSync('dynatrace_alerts.csv', 'utf8').trim().split('\n');
        const rows = csvData.slice(1).map(line => line.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/).map(v => v.replace(/^"|"$/g, '')));

        const today = new Date().toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
        const todayRows = rows.filter(r => r[0].startsWith(today));

        const summary = {};

        todayRows.forEach(([tgl, title, state, severity, impact, entities]) => {
            const key = `${title} | ${entities}`;
            if (!summary[key]) summary[key] = { open: 0, resolved: 0, severity, impact };
            if (state.toUpperCase() === 'OPEN') summary[key].open++;
            else if (state.toUpperCase() === 'RESOLVED' || state.toUpperCase() === 'CLOSED') summary[key].resolved++;
        });

        let reportText = `?? *Dynatrace Daily Report*\nTanggal: ${today}\n???????????????\n`;
        if (Object.keys(summary).length === 0) {
            reportText += `Tidak ada alert hari ini ?`;
        } else {
            for (const [key, data] of Object.entries(summary)) {
                reportText += `• *${key}*\n  ??Open: ${data.open} | ?Resolved: ${data.resolved} | Sev: ${data.severity}\n`;
            }
        }

        if (groupName) {
            const chats = await client.getChats();
            const group = chats.find(c => c.isGroup && c.name.toLowerCase().includes(groupName.toLowerCase()));
            if (group) await client.sendMessage(group.id._serialized, reportText);
        }

        res.send(reportText);
    } catch (err) {
        console.error("Gagal buat report:", err);
        res.status(500).send("Gagal membuat laporan: " + err.message);
    }
});


app.listen(port, '0.0.0.0', () => {
    console.log(`API berjalan di http://localhost:${port}`);

    // Cek dan buat header file CSV jika belum ada (hanya sekali)
    const logFilePath = 'dynatrace_alerts.csv';
    if (!fs.existsSync(logFilePath) || fs.readFileSync(logFilePath, 'utf8').trim() === '') {
        console.log("Membuat header untuk file log CSV.");
        fs.writeFileSync(logFilePath, "Tanggal,Title,State,Severity,Entities\n");
    }
});
 