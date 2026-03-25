require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs');
const path = require('path');

const token = process.env.BOT_TOKEN;
const adminId = parseInt(process.env.ADMIN_ID);
const bot = new TelegramBot(token, { polling: true });

// Simple Database (using JSON file)
const dbPath = path.join(__dirname, 'database.json');
function getDB() {
    return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
}
function saveDB(data) {
    fs.writeFileSync(dbPath, JSON.stringify(data, null, 2));
}

// --- Helper Functions ---
function isAdmin(id) {
    return id === adminId;
}

function isBanned(userId) {
    const db = getDB();
    const user = db.users.find(u => u.id === userId);
    return user && user.banned;
}

// --- Keyboards ---
const mainMenu = {
    reply_markup: {
        keyboard: [
            ['🛍 Products', '📞 Support'],
            ['⚙️ Settings']
        ],
        resize_keyboard: true
    }
};

const adminMenu = {
    reply_markup: {
        keyboard: [
            ['📦 Manage Products', '📢 Broadcast'],
            ['💳 Edit Payment', '🚫 Ban/Unban User'],
            ['🏠 Main Menu']
        ],
        resize_keyboard: true
    }
};

// --- Bot Logic ---

bot.onText(/\/start/, (msg) => {
    const chatId = msg.chat.id;
    if (isBanned(chatId)) return bot.sendMessage(chatId, "You are banned from using this bot.");
    
    const db = getDB();
    if (!db.users.find(u => u.id === chatId)) {
        db.users.push({ id: chatId, username: msg.from.username, banned: false });
        saveDB(db);
    }

    bot.sendMessage(chatId, "Welcome to Digital Shop! 🛒\n\nChoose an option below:", mainMenu);
});

bot.on('message', async (msg) => {
    const chatId = msg.chat.id;
    const text = msg.text;
    if (isBanned(chatId)) return;

    if (text === '🛍 Products') {
        const db = getDB();
        const buttons = db.products.map(p => [{ text: `${p.name} - ${p.price} MMK`, callback_data: `buy_${p.id}` }]);
        bot.sendMessage(chatId, "Select a product to buy:", {
            reply_markup: { inline_keyboard: buttons }
        });
    }

    if (text === '📞 Support') {
        bot.sendMessage(chatId, `Contact Admin for support: @${(await bot.getChat(adminId)).username || 'Admin'}\nOr click below:`, {
            reply_markup: {
                inline_keyboard: [[{ text: "Chat with Admin", url: `tg://user?id=${adminId}` }]]
            }
        });
    }

    if (text === '⚙️ Settings') {
        if (isAdmin(chatId)) {
            bot.sendMessage(chatId, "Admin Settings Panel:", adminMenu);
        } else {
            bot.sendMessage(chatId, "User settings coming soon...");
        }
    }

    if (text === '🏠 Main Menu') {
        bot.sendMessage(chatId, "Returning to main menu...", mainMenu);
    }

    // Admin Features
    if (isAdmin(chatId)) {
        if (text === '📦 Manage Products') {
            const db = getDB();
            let msgText = "Current Products:\n\n";
            db.products.forEach((p, i) => {
                msgText += `${i+1}. ${p.name} (${p.price} MMK)\n`;
            });
            msgText += "\nTo add: /add [name] [price] [description] [content]\nTo delete: /del [id]";
            bot.sendMessage(chatId, msgText);
        }

        if (text === '📢 Broadcast') {
            bot.sendMessage(chatId, "Send the message you want to broadcast to all users (use /bc [message]):");
        }

        if (text === '🚫 Ban/Unban User') {
            bot.sendMessage(chatId, "To ban: /ban [user_id]\nTo unban: /unban [user_id]");
        }

        if (text === '💳 Edit Payment') {
            const db = getDB();
            const msgText = `Current Payment Info:\n\nKPay: ${db.settings.kpay_number}\nWave: ${db.settings.wave_number}\nName: ${db.settings.payment_name}\n\nTo update, use:\n/setpayment [kpay_no] [wave_no] [name]`;
            bot.sendMessage(chatId, msgText);
        }
    }
});

// --- Callback Queries (Buying Flow) ---
bot.on('callback_query', (query) => {
    const chatId = query.message.chat.id;
    const data = query.data;

    if (data.startsWith('buy_')) {
        const productId = data.split('_')[1];
        const db = getDB();
        const product = db.products.find(p => p.id === productId);
        
        const paymentMsg = `Product: ${product.name}\nPrice: ${product.price} MMK\n\n` +
            `Please pay to:\nKPay: ${db.settings.kpay_number} (${db.settings.payment_name})\n` +
            `Wave: ${db.settings.wave_number} (${db.settings.payment_name})\n\n` +
            `After payment, please send the screenshot (slip) here.`;
        
        bot.sendMessage(chatId, paymentMsg);
        // Track that this user is trying to buy this product
        const userIndex = db.users.findIndex(u => u.id === chatId);
        db.users[userIndex].pending_buy = productId;
        saveDB(db);
    }

    if (data.startsWith('approve_')) {
        const [_, orderId] = data.split('_');
        const db = getDB();
        const order = db.orders.find(o => o.id === orderId);
        if (order && order.status === 'pending') {
            order.status = 'approved';
            const product = db.products.find(p => p.id === order.productId);
            bot.sendMessage(order.userId, `✅ Your payment for ${product.name} has been approved!\n\nHere is your content:\n${product.content}`);
            bot.sendMessage(adminId, `Order ${orderId} approved.`);
            saveDB(db);
        }
    }

    if (data.startsWith('reject_')) {
        const [_, orderId] = data.split('_');
        const db = getDB();
        const order = db.orders.find(o => o.id === orderId);
        if (order && order.status === 'pending') {
            order.status = 'rejected';
            bot.sendMessage(order.userId, `❌ Your payment slip was rejected. Please contact support.`);
            bot.sendMessage(adminId, `Order ${orderId} rejected.`);
            saveDB(db);
        }
    }
});

// --- Photo Handling (Payment Slips) ---
bot.on('photo', (msg) => {
    const chatId = msg.chat.id;
    const db = getDB();
    const user = db.users.find(u => u.id === chatId);

    if (user && user.pending_buy) {
        const productId = user.pending_buy;
        const product = db.products.find(p => p.id === productId);
        const orderId = Date.now().toString();
        
        db.orders.push({
            id: orderId,
            userId: chatId,
            productId: productId,
            status: 'pending',
            timestamp: new Date().toISOString()
        });
        user.pending_buy = null;
        saveDB(db);

        bot.sendMessage(chatId, "Slip received! Please wait for admin approval.");
        
        // Notify Admin
        bot.sendPhoto(adminId, msg.photo[msg.photo.length - 1].file_id, {
            caption: `New Order! 🔔\nUser: ${msg.from.first_name} (@${msg.from.username || 'N/A'})\nProduct: ${product.name}\nPrice: ${product.price} MMK`,
            reply_markup: {
                inline_keyboard: [
                    [{ text: "✅ Approve", callback_data: `approve_${orderId}` }, { text: "❌ Reject", callback_data: `reject_${orderId}` }]
                ]
            }
        });
    }
});

// --- Admin Commands ---
bot.onText(/\/add (.+) (.+) (.+) (.+)/, (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const [_, name, price, desc, content] = match;
    const db = getDB();
    const id = name.toLowerCase().replace(/ /g, '_');
    db.products.push({ id, name, price: parseInt(price), description: desc, content });
    saveDB(db);
    bot.sendMessage(msg.chat.id, `Product ${name} added!`);
});

bot.onText(/\/del (.+)/, (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const id = match[1];
    const db = getDB();
    db.products = db.products.filter(p => p.id !== id);
    saveDB(db);
    bot.sendMessage(msg.chat.id, `Product ${id} deleted!`);
});

bot.onText(/\/bc (.+)/, (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const text = match[1];
    const db = getDB();
    db.users.forEach(user => {
        bot.sendMessage(user.id, `📢 Announcement:\n\n${text}`).catch(e => console.log(`Failed to send to ${user.id}`));
    });
    bot.sendMessage(msg.chat.id, "Broadcast sent!");
});

bot.onText(/\/ban (.+)/, (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const userId = parseInt(match[1]);
    const db = getDB();
    const user = db.users.find(u => u.id === userId);
    if (user) {
        user.banned = true;
        saveDB(db);
        bot.sendMessage(msg.chat.id, `User ${userId} banned.`);
    }
});

bot.onText(/\/unban (.+)/, (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const userId = parseInt(match[1]);
    const db = getDB();
    const user = db.users.find(u => u.id === userId);
    if (user) {
        user.banned = false;
        saveDB(db);
        bot.sendMessage(msg.chat.id, `User ${userId} unbanned.`);
    }
});

bot.onText(/\/setpayment (.+) (.+) (.+)/, (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const [_, kpay, wave, name] = match;
    const db = getDB();
    db.settings.kpay_number = kpay;
    db.settings.wave_number = wave;
    db.settings.payment_name = name;
    saveDB(db);
    bot.sendMessage(msg.chat.id, `Payment info updated!\nKPay: ${kpay}\nWave: ${wave}\nName: ${name}`);
});

console.log("Bot is running...");
