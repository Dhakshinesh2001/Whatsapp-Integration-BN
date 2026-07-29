// db.js
const mysql = require('mysql2/promise');

if (!process.env.DB_PASSWORD) {
    console.error('⚠️ WARNING: DB_PASSWORD is undefined! Check your environment variables.');
}

// Create connection pool
const db = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

/**
 * Initializes the database and creates the logging table if it doesn't exist.
 */
async function initDB() {
    try {
        const connection = await db.getConnection();
        console.log('✅ Connected to MySQL Database!');

        const createTableQuery = `
            CREATE TABLE IF NOT EXISTS webhook_logs (
                id INT AUTO_INCREMENT PRIMARY KEY,
                source VARCHAR(50) NOT NULL,            -- 'woocommerce', 'whatsapp_inbound', 'whatsapp_outbound', etc.
                event_type VARCHAR(100) NULL,          -- e.g., 'order.created', 'message_sent', 'ping'
                order_id VARCHAR(50) NULL,             -- WooCommerce Order ID if applicable
                recipient VARCHAR(50) NULL,            -- Phone number if applicable
                payload JSON NULL,                     -- Raw JSON payload sent or received
                status_code INT DEFAULT 200,           -- HTTP response status code
                error_message TEXT NULL,               -- Error details if failed
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `;

        await connection.query(createTableQuery);
        console.log('✅ Database table `webhook_logs` ready.');
        connection.release();
    } catch (error) {
        console.error('❌ Database initialization failed:', error.message);
    }
}

// Run DB table initialization on module load
initDB();

/**
 * Helper to log incoming Webhook calls (WooCommerce or WhatsApp)
 */
async function logWebhookPayload({ source, eventType, orderId = null, recipient = null, payload, statusCode = 200, errorMessage = null }) {
    try {
        const query = `
            INSERT INTO webhook_logs (source, event_type, order_id, recipient, payload, status_code, error_message)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `;
        const values = [
            source,
            eventType,
            orderId ? String(orderId) : null,
            recipient ? String(recipient) : null,
            JSON.stringify(payload || {}),
            statusCode,
            errorMessage
        ];
        await db.query(query, values);
    } catch (err) {
        console.error('⚠️ DB Log Insert Failed (Webhook):', err.message);
    }
}

/**
 * Helper to log outgoing WhatsApp payloads and responses
 */
async function logWhatsAppPayload({ recipient, payload, statusCode = 200, errorMessage = null, orderId = null }) {
    try {
        const query = `
            INSERT INTO webhook_logs (source, event_type, order_id, recipient, payload, status_code, error_message)
            VALUES ('whatsapp_outbound', 'template_message', ?, ?, ?, ?, ?)
        `;
        const values = [
            orderId ? String(orderId) : null,
            recipient ? String(recipient) : null,
            JSON.stringify(payload || {}),
            statusCode,
            errorMessage
        ];
        await db.query(query, values);
    } catch (err) {
        console.error('⚠️ DB Log Insert Failed (WhatsApp):', err.message);
    }
}

module.exports = {
    db,
    logWebhookPayload,
    logWhatsAppPayload
};