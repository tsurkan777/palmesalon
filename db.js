const Database = require('better-sqlite3');
const path = require('path');
const bcrypt = require('bcryptjs');

const db = new Database(path.join(__dirname, 'database.sqlite'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS holidays (
    date TEXT PRIMARY KEY
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    note TEXT,
    reminder_sent INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(date, time)
  );

  CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL
  );
`);

// 🔧 АВТОМАТИЧНЕ ВИПРАВЛЕННЯ: Додаємо колонку, якщо її немає в старій базі
try {
  db.prepare('SELECT reminder_sent FROM bookings LIMIT 1').get();
} catch (err) {
  if (err.message.includes('no such column')) {
    console.log('🔧 Оновлення бази даних: додаємо колонку reminder_sent...');
    db.exec('ALTER TABLE bookings ADD COLUMN reminder_sent INTEGER DEFAULT 0');
    console.log('✅ База даних успішно оновлена!');
  }
}

const adminExists = db.prepare('SELECT 1 FROM admins WHERE username = ?').get('admin');
if (!adminExists) {
  const hash = bcrypt.hashSync(process.env.ADMIN_PASSWORD || 'admin123', 10);
  db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run('admin', hash);
}

const defaults = {
  workDays: '[1,2,3,4,5,6]',
  startTime: '09:00',
  endTime: '20:00',
  slotMinutes: '60',
  salonName: 'Салон Краси "Аврора"',
  salonDescription: 'Професійний догляд за вашою красою. Манікюр, педикюр, перукарські послуги, косметологія.',
  salonPhone: '+380 00 000 00 00',
  salonAddress: 'м. Київ, вул. Хрещатик, 1'
};

const insertStmt = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [key, value] of Object.entries(defaults)) {
  insertStmt.run(key, String(value));
}

module.exports = db;