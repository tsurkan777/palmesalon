const cron = require('node-cron');
const db = require('./db');
const { notifyOwner } = require('./notifier');

/**
 * Перевіряє бронювання кожні 10 хвилин і надсилає нагадування за 2 години до візиту
 */
function startReminderScheduler() {
  // Запускаємо кожні 10 хвилин
  cron.schedule('*/10 * * * *', () => {
    console.log('⏰ Перевірка нагадувань...');
    
    try {
      const now = new Date();
      const twoHoursLater = new Date(now.getTime() + 2 * 60 * 60 * 1000); // За 2 години ДО візиту
      
      // Форматуємо дати для порівняння
      const nowStr = now.toISOString().slice(0, 16);
      const twoHoursStr = twoHoursLater.toISOString().slice(0, 16);
      
      // Знаходимо бронювання в діапазоні "зараз + 2 години"
      const upcomingBookings = db.prepare(`
        SELECT * FROM bookings 
        WHERE date || 'T' || time >= ? 
        AND date || 'T' || time <= ?
        AND reminder_sent = 0
      `).all(nowStr, twoHoursStr);
      
      if (upcomingBookings.length === 0) {
        console.log('✅ Немає бронювань для нагадування');
        return;
      }
      
      console.log(`📬 Знайдено ${upcomingBookings.length} бронювань для нагадування`);
      
      for (const booking of upcomingBookings) {
        // Форматуємо дату українською
        const bookingDate = new Date(booking.date);
        const dateFormatted = bookingDate.toLocaleDateString('uk-UA', { 
          weekday: 'long', 
          day: 'numeric', 
          month: 'long' 
        });
        
        const reminderText = 
          `⏰ НАГАДУВАННЯ ПРО БРОНЮВАННЯ\n\n` +
          `Через 2 години у вас запис:\n\n` +
          `📅 ${dateFormatted}\n` +
          `🕐 о ${booking.time}\n\n` +
          `👤 Клієнт: ${booking.name}\n` +
          `📞 ${booking.phone}` +
          (booking.note ? `\n📝 Коментар: ${booking.note}` : '') +
          `\n\nПідготуйтеся до візиту! 💅`;
        
        // Надсилаємо нагадування власниці
        notifyOwner({ ...booking, text: reminderText });
        
        // Позначаємо що нагадування надіслано
        db.prepare('UPDATE bookings SET reminder_sent = 1 WHERE id = ?').run(booking.id);
        
        console.log(`✅ Нагадування надіслано для бронювання #${booking.id}`);
      }
    } catch (err) {
      console.error('❌ Помилка в scheduler:', err);
    }
  });
  
  console.log('✅ Scheduler запущено (перевірка кожні 10 хвилин)');
}
  
 
/**
 * Автоматично видаляє бронювання старше 30 днів
 */
function startCleanupScheduler() {
  // Запускаємо щодня о 3:00 ночі
  cron.schedule('0 3 * * *', () => {
    console.log('🧹 Очищення старих бронювань...');
    
    try {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      const dateStr = thirtyDaysAgo.toISOString().split('T')[0];
      
      const result = db.prepare('DELETE FROM bookings WHERE date < ?').run(dateStr);
      
      if (result.changes > 0) {
        console.log(`🗑️ Видалено ${result.changes} старих бронювань`);
      } else {
        console.log('✅ Старих бронювань немає');
      }
    } catch (err) {
      console.error('❌ Помилка очищення:', err);
    }
  });
  
  console.log('✅ Очищення запущено (щодня о 3:00)');
}

module.exports = { startReminderScheduler, startCleanupScheduler };