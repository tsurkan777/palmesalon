require('dotenv').config();
const express = require('express');
const session = require('express-session');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { notifyOwner } = require('./notifier');
const { startReminderScheduler, startCleanupScheduler } = require('./scheduler');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: process.env.SESSION_SECRET || 'change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 24 * 60 * 60 * 1000 }
}));

// === ПУБЛІЧНІ API ===

app.get('/api/info', (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const info = {};
  for (const r of rows) info[r.key] = r.value;
  res.json({
    name: info.salonName || 'Салон Краси',
    description: info.salonDescription || '',
    phone: info.salonPhone || '',
    address: info.salonAddress || ''
  });
});

app.get('/api/slots', (req, res) => {
  try {
    const { date } = req.query;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'Некоректна дата' });
    }

    const settings = getSettings();
    const workDays = settings.workDays;
    const dayOfWeek = new Date(date).getDay();

    if (!workDays.includes(dayOfWeek)) {
      return res.json({ available: false, reason: 'Цей день — вихідний' });
    }

    const holiday = db.prepare('SELECT 1 FROM holidays WHERE date = ?').get(date);
    if (holiday) {
      return res.json({ available: false, reason: 'Цей день — вихідний' });
    }

    const slots = generateSlots(settings.startTime, settings.endTime, settings.slotMinutes);
    const booked = db.prepare('SELECT time FROM bookings WHERE date = ?').all(date).map(r => r.time);
    const available = slots.filter(s => !booked.includes(s));

    res.json({ available: true, slots: available });
  } catch (err) {
    console.error('Помилка в /api/slots:', err);
    res.status(500).json({ error: 'Помилка сервера: ' + err.message });
  }
});

app.post('/api/booking', async (req, res) => {
  try {
    const { date, time, name, phone, note } = req.body;

    if (!date || !time || !name || !phone) {
      return res.status(400).json({ error: 'Заповніть усі обовʼязкові поля' });
    }
    if (name.trim().length < 2) {
      return res.status(400).json({ error: 'Введіть своє імʼя' });
    }
    if (!/^[+\d\s()-]{7,20}$/.test(phone)) {
      return res.status(400).json({ error: 'Некоректний номер телефону' });
    }

    const result = db.prepare(
      'INSERT INTO bookings (date, time, name, phone, note) VALUES (?, ?, ?, ?, ?)'
    ).run(date, time, name.trim(), phone.trim(), (note || '').trim());

    const booking = { id: result.lastInsertRowid, date, time, name: name.trim(), phone: phone.trim(), note };
    await notifyOwner(booking);

    res.json({ success: true, id: result.lastInsertRowid });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint')) {
      return res.status(409).json({ error: 'Цей час вже зайнятий. Оберіть інший.' });
    }
    console.error('Помилка в /api/booking:', err);
    res.status(500).json({ error: 'Помилка сервера' });
  }
});

// === АДМІНКА ===

function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  res.status(401).json({ error: 'Не авторизовано' });
}

app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
    return res.status(401).json({ error: 'Невірний логін або пароль' });
  }
  req.session.isAdmin = true;
  req.session.username = admin.username;
  res.json({ success: true });
});

app.post('/api/admin/logout', (req, res) => {
  req.session.destroy();
  res.json({ success: true });
});

app.get('/api/admin/check', (req, res) => {
  res.json({ isAdmin: !!(req.session && req.session.isAdmin) });
});

app.get('/api/admin/settings', requireAdmin, (req, res) => {
  res.json(getSettings());
});

app.post('/api/admin/settings', requireAdmin, (req, res) => {
  try {
    const { workDays, startTime, endTime, slotMinutes, salonName, salonDescription, salonPhone, salonAddress } = req.body;
    const updates = { workDays, startTime, endTime, slotMinutes, salonName, salonDescription, salonPhone, salonAddress };
    const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    const tx = db.transaction(() => {
      for (const [k, v] of Object.entries(updates)) {
        if (v !== undefined) {
          const val = Array.isArray(v) ? JSON.stringify(v) : String(v);
          stmt.run(k, val);
        }
      }
    });
    tx();
    res.json({ success: true });
  } catch (err) {
    console.error('Помилка збереження налаштувань:', err);
    res.status(500).json({ error: 'Помилка сервера' });
  }
});

app.get('/api/admin/holidays', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT date FROM holidays ORDER BY date').all();
  res.json(rows.map(r => r.date));
});

app.post('/api/admin/holidays', requireAdmin, (req, res) => {
  const { date } = req.body;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Некоректна дата' });
  db.prepare('INSERT OR IGNORE INTO holidays (date) VALUES (?)').run(date);
  res.json({ success: true });
});

app.delete('/api/admin/holidays/:date', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM holidays WHERE date = ?').run(req.params.date);
  res.json({ success: true });
});

app.get('/api/admin/bookings', requireAdmin, (req, res) => {
  const { from, to } = req.query;
  let sql = 'SELECT * FROM bookings';
  const params = [];
  if (from && to) {
    sql += ' WHERE date BETWEEN ? AND ?';
    params.push(from, to);
  }
  sql += ' ORDER BY date DESC, time DESC';
  const rows = db.prepare(sql).all(...params);
  res.json(rows);
});

// ✅ ВИПРАВЛЕНЕ РУЧНЕ ВИДАЛЕННЯ (з захистом від помилок)
app.delete('/api/admin/bookings/:id', requireAdmin, (req, res) => {
  try {
    db.prepare('DELETE FROM bookings WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Помилка видалення:', err);
    res.status(500).json({ error: 'Помилка сервера при видаленні' });
  }
});

app.post('/api/admin/password', requireAdmin, (req, res) => {
  const { oldPassword, newPassword } = req.body;
  const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(req.session.username);
  if (!bcrypt.compareSync(oldPassword, admin.password_hash)) {
    return res.status(400).json({ error: 'Невірний старий пароль' });
  }
  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'Пароль має бути мінімум 6 символів' });
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hash, admin.id);
  res.json({ success: true });
});

app.post('/api/admin/cleanup', requireAdmin, (req, res) => {
  try {
    const { days } = req.body;
    const daysToDelete = days || 30;
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - daysToDelete);
    const dateStr = cutoffDate.toISOString().split('T')[0];
    
    const result = db.prepare('DELETE FROM bookings WHERE date < ?').run(dateStr);
    res.json({ 
      success: true, 
      deleted: result.changes,
      message: `Видалено ${result.changes} бронювань старше ${daysToDelete} днів`
    });
  } catch (err) {
    console.error('Помилка очищення:', err);
    res.status(500).json({ error: 'Помилка сервера' });
  }
});

app.get('/api/admin/stats', requireAdmin, (req, res) => {
  try {
    const totalBookings = db.prepare('SELECT COUNT(*) as count FROM bookings').get().count;
    const todayBookings = db.prepare("SELECT COUNT(*) as count FROM bookings WHERE date = date('now')").get().count;
    const upcomingBookings = db.prepare("SELECT COUNT(*) as count FROM bookings WHERE date >= date('now')").get().count;
    const oldBookings = db.prepare("SELECT COUNT(*) as count FROM bookings WHERE date < date('now', '-30 days')").get().count;
    
    res.json({
      total: totalBookings,
      today: todayBookings,
      upcoming: upcomingBookings,
      old: oldBookings
    });
  } catch (err) {
    console.error('Помилка статистики:', err);
    res.status(500).json({ error: 'Помилка сервера' });
  }
});

// === ДОПОМОЖНІ ФУНКЦІЇ ===

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const s = {};
  for (const r of rows) s[r.key] = r.value;
  
  let workDays = [1, 2, 3, 4, 5, 6];
  try {
    if (s.workDays) {
      const parsed = JSON.parse(String(s.workDays));
      if (Array.isArray(parsed)) workDays = parsed;
    }
  } catch (e) {
    console.log('workDays не парситься, використовуємо за замовчуванням');
  }
  
  return {
    workDays: workDays,
    startTime: s.startTime || '09:00',
    endTime: s.endTime || '20:00',
    slotMinutes: parseInt(s.slotMinutes || '60', 10),
    salonName: s.salonName || 'Салон',
    salonDescription: s.salonDescription || '',
    salonPhone: s.salonPhone || '',
    salonAddress: s.salonAddress || ''
  };
}

function generateSlots(start, end, minutes) {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  const slots = [];
  for (let m = startMin; m + minutes <= endMin; m += minutes) {
    const h = Math.floor(m / 60);
    const mm = m % 60;
    slots.push(`${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
  }
  return slots;
}

// === ЗАПУСК ===
startReminderScheduler();
startCleanupScheduler();

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✅ Сервер запущено: http://localhost:${PORT}`);
  console.log(`🔐 Адмінка: http://localhost:${PORT}/admin.html`);
  console.log(`👤 Логін: admin / ${process.env.ADMIN_PASSWORD || 'admin123'}`);
});