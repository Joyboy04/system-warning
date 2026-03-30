require('dotenv').config();
const axios = require('axios');
const { Pool } = require('pg');
const moment = require('moment');
const cron = require('node-cron');

// ============ ENV CONFIGURATION ============
const STATION_ID = process.env.STATION_ID;
const ID_STASIUN = process.env.ID_STASIUN;
const API_KEY = process.env.API_KEY;
const API_SECRET = process.env.API_SECRET;
const CRON = process.env.CRON || '* * * * *'; // Default: setiap 1 menit

// Telegram Config
const TELEGRAM_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_IDS = process.env.TELEGRAM_CHAT_IDS.split(','); // Bisa banyak ID, pisahkan dengan koma

// ============ DATABASE CONFIGURATION ============
const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'biosensor_latest',
  password: process.env.DB_PASS || 'rahasia',
  port: process.env.DB_PORT || 5432,
});

// ============ ENDPOINT KLHK ============
const API_URL = 'https://ppkl.menlhk.go.id/onlimo/uji/connect/uji_data_onlimo';

// ============ FUNGSI: Kirim Notifikasi ke Telegram ============
async function kirimTelegram(pesan) {
  for (const id of TELEGRAM_CHAT_IDS) {
    try {
      const url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
      const res = await axios.post(url, {
        chat_id: id.trim(),
        text: pesan,
        // parse_mode: "Markdown" // Untuk bold / formatting pesan
      });
      console.log(`📤 Telegram terkirim ke ${id.trim()}:`, res.data.ok);
    } catch (err) {
      console.error(`❌ Gagal kirim ke Telegram ID ${id.trim()}:`, err.message);
    }
  }
}

// ============ FUNGSI: Kirim Data + Deteksi Ambang Batas ============
async function kirimData() {
  try {
    const now = moment();
    const tanggal = now.format("YYYY-MM-DD");
    const jam = now.format("HH:00:00");

    const client = await pool.connect();

    // Ambil data terbaru untuk setiap parameter dari tabel PostgreSQL
    const query = `
      SELECT
        MAX(CASE WHEN parameter = 'pm2_5' THEN value END) AS "PM2_5",
        MAX(CASE WHEN parameter = 'pm10' THEN value END) AS "PM10",
        MAX(CASE WHEN parameter = 'o3' THEN value END) AS "O3",
        MAX(CASE WHEN parameter = 'no2' THEN value END) AS "NO2",
        MAX(CASE WHEN parameter = 'co' THEN value END) AS "CO",
        MAX(CASE WHEN parameter = 'so2' THEN value END) AS "SO2",
        MAX(CASE WHEN parameter = 'hc' THEN value END) AS "HC"
      FROM (
        SELECT DISTINCT ON (parameter) parameter, value
        FROM measurements_measurement
        WHERE station_id = $1
        ORDER BY parameter, timestamp DESC
      ) AS sub;
    `;
    const result = await client.query(query, [STATION_ID]);
    client.release();

    const row = result.rows[0];

    // ============ AMBANG BATAS PARAMETER ============
    const ambang = {
      PM2_5: 20,  // Contoh batas
      PM10: 3,
      O3: 100.00,
      NO2: 100,
      CO: 80,
      SO2: 100,
      HC: 100
    };

    // ============ DETEKSI PELANGGARAN ============
    const pelanggaran = [];
    for (let [param, batas] of Object.entries(ambang)) {
      const val = row[param];
      if (val !== null && val > batas) {
        pelanggaran.push(`${param} = ${val} (batas ${batas})`);
      }
    }

    // Kirim notifikasi Telegram jika ada parameter yang melebihi ambang batas
    if (pelanggaran.length > 0) {
      const pesan = `⚠️ *ALERT* dari *${ID_STASIUN}* (station_id: ${STATION_ID})\n` +
        `📅 ${tanggal} ⏰ ${jam}\n` +
        pelanggaran.join('\n');
      await kirimTelegram(pesan);
    }

    // ============ PERSIAPKAN DATA UNTUK KLHK ============
    const payload = {
      data: {
        IDStasiun: ID_STASIUN,
        Tanggal: tanggal,
        Jam: jam,
        PM2_5: row.PM2_5,
        PM10: row.PM10,
        O3: row.O3,
        NO2: row.NO2,
        CO: row.CO,
        SO2: row.SO2,
        HC: row.HC,
      },
      apikey: API_KEY,
      apisecret: API_SECRET
    };

    // Tampilkan payload ke console
    console.log(`[${tanggal} ${jam}] 🧪 [station_id: ${STATION_ID}] Payload:\n`, JSON.stringify(payload, null, 2));

    // Jangan kirim ke KLHK jika ada data null
    if (Object.values(payload.data).some(val => val === null || val === undefined)) {
      console.log(`[${tanggal} ${jam}] ⚠️ Data null, tidak dikirim.`);
      return;
    }

    // ============ KIRIM DATA KE KLHK ============
    const response = await axios.post(API_URL, payload, {
      headers: { 'Content-Type': 'application/json' }
    });

    console.log(`[${tanggal} ${jam}] ✅ Sukses kirim ke KLHK:`, response.data);
  } catch (error) {
    console.error(`[${STATION_ID}] ❌ Gagal kirim:`, error.response?.data || error.message);
  }
}

// ============ JADWALKAN CRON ============
cron.schedule(CRON, () => {
  console.log(`[${STATION_ID}] ⏱ Cron trigger`);
  kirimData();
});
