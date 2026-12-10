const fetch = require('node-fetch');

async function notifyOwner(booking) {
  const text = booking.text || 
    `🔔 Нове бронювання!\n\n` +
    `📅 Дата: ${booking.date}\n` +
    `⏰ Час: ${booking.time}\n` +
    `👤 Ім'я: ${booking.name}\n` +
    `📞 Телефон: ${booking.phone}` +
    (booking.note ? `\n📝 Нотатка: ${booking.note}` : '');

  console.log('\n=== НОВЕ БРОНЮВАННЯ ===');
  console.log(text);
  console.log('========================\n');

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (token && chatId) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text })
      });
      if (!res.ok) {
        console.error('Telegram API error:', await res.text());
      }
    } catch (err) {
      console.error('Помилка надсилання в Telegram:', err.message);
    }
  }
}

module.exports = { notifyOwner };