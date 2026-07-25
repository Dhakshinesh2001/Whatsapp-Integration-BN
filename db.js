// require('dotenv').config();
const mysql = require('mysql2/promise');

if (!process.env.DB_PASSWORD) {
    console.error('⚠️ WARNING: DB_PASSWORD is undefined! Ensure it is set in Hostinger App Manager.');
}
// Create a connection pool
const db = mysql.createPool({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

// Test the connection on startup
(async () => {
    try {
        const connection = await db.getConnection();
        console.log('✅ Successfully connected to Hostinger MySQL Database!');
        connection.release();
    } catch (error) {
        console.error('❌ Database connection failed:', error.message);
    }
})();

module.exports = db;