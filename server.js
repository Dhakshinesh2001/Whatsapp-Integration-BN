require('dotenv').config();
const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const { logWebhookPayload, logWhatsAppPayload } = require('./db');

const app = express();

// Capture raw body for WooCommerce HMAC verification
app.use(express.json({
    verify: (req, res, buf) => {
        req.rawBody = buf;
    }
}));
app.use(express.urlencoded({ extended: true }));

const PORT = process.env.PORT || 3000;
const { 
    WA_PHONE_NUMBER_ID, 
    WA_ACCESS_TOKEN, 
    WEBHOOK_VERIFY_TOKEN, 
    WC_WEBHOOK_SECRET 
} = process.env;

// Global Console Logging Middleware
app.use((req, res, next) => {
    console.log('\n--------------------------------------------------');
    console.log(`📥 [${new Date().toISOString()}] ${req.method} ${req.originalUrl}`);
    console.log('📌 Headers:', JSON.stringify(req.headers, null, 2));
    console.log('📦 Body:', JSON.stringify(req.body, null, 2));
    console.log('--------------------------------------------------\n');
    next();
});

/**
 * Helper: Verify WooCommerce Webhook Signature
 */
function verifyWooCommerceSignature(req) {
    if (!WC_WEBHOOK_SECRET) return true;
    const signatureHeader = req.headers['x-wc-webhook-signature'];
    if (!signatureHeader || !req.rawBody) return false;

    const expectedSignature = crypto
        .createHmac('sha256', WC_WEBHOOK_SECRET)
        .update(req.rawBody)
        .digest('base64');

    return crypto.timingSafeEqual(
        Buffer.from(signatureHeader),
        Buffer.from(expectedSignature)
    );
}

/**
 * Helper: Send WhatsApp Notification & Log Outbound Payload
 */
async function sendWhatsAppTemplateNotification(toPhone, customerName, orderId, orderTotal) {
    if (!WA_PHONE_NUMBER_ID || !WA_ACCESS_TOKEN) {
        console.warn('⚠️ WhatsApp credentials missing in .env; skipping message.');
        return;
    }

    const formattedPhone = String(toPhone).replace(/\D/g, '');
    const url = `https://graph.facebook.com/v22.0/${WA_PHONE_NUMBER_ID}/messages`;

    const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: formattedPhone,
        type: 'template',
        template: {
            name: process.env.WA_TEMPLATE_NAME || 'order_confirmation',
            language: { code: process.env.WA_TEMPLATE_LANG || 'en_US' },
            components: [
                {
                    type: 'body',
                    parameters: [
                        { type: 'text', text: customerName },
                        { type: 'text', text: String(orderId) },
                        { type: 'text', text: String(orderTotal) }
                    ]
                }
            ]
        }
    };

    try {
        // const response = await axios.post(url, payload, {
        //     headers: {
        //         'Authorization': `Bearer ${WA_ACCESS_TOKEN}`,
        //         'Content-Type': 'application/json'
        //     }
        // });

        console.log(`✅ WhatsApp notification sent to ${formattedPhone}. Message ID: ${response.data.messages?.[0]?.id}`);

        // 💾 Log Successful Outbound Request to MySQL
        await logWhatsAppPayload({
            recipient: formattedPhone,
            payload: { request: payload, response: response.data || null },
            statusCode: response.status,
            orderId: orderId
        });

    } catch (error) {
        const errData = error.response?.data || error.message;
        console.error('❌ Failed to send WhatsApp message:', errData);

        // 💾 Log Failed Outbound Request to MySQL
        await logWhatsAppPayload({
            recipient: formattedPhone,
            payload: { request: payload, error: errData },
            statusCode: error.response?.status || 500,
            errorMessage: JSON.stringify(errData),
            orderId: orderId
        });
    }
}

// Webhook Handler
async function handleWebhookPayload(req, res) {
    const body = req.body;
    const wcTopic = req.headers['x-wc-webhook-topic'];

    // 1. Ignore WP REST API error responses
    if (body && body.code === 'rest_no_route') {
        console.warn('⚠️ Received WP REST 404 payload on webhook endpoint. Ignoring.');
        return res.status(200).send('Ignored WP REST error payload');
    }

    // 2. WooCommerce Webhooks Processing
    if (wcTopic || (body && body.id && body.billing)) {
        if (!verifyWooCommerceSignature(req)) {
            console.error('⛔ Invalid WooCommerce Webhook Signature.');
            
            // Log HMAC Failure
            await logWebhookPayload({
                source: 'woocommerce',
                eventType: wcTopic || 'unknown',
                payload: body,
                statusCode: 401,
                errorMessage: 'Invalid HMAC Signature'
            });

            return res.status(401).send('Invalid HMAC Signature');
        }

        // Handle WooCommerce Ping/Handshake event
        if (body.webhook_id) {
            console.log(`🔔 WooCommerce Ping received! Webhook ID: ${body.webhook_id}`);
            
            await logWebhookPayload({
                source: 'woocommerce',
                eventType: 'ping',
                payload: body
            });

            return res.status(200).send('Ping Acknowledged');
        }

        const orderId = body.id;
        const status = body.status;
        const customerFirstName = body.billing?.first_name || 'Customer';
        const customerLastName = body.billing?.last_name || '';
        const fullCustomerName = `${customerFirstName} ${customerLastName}`.trim();
        const phone = body.billing?.phone;
        const total = `${body.currency_symbol || '$'}${body.total}`;

        console.log(`🛒 Order #${orderId} - Status: ${status}`);
        console.log(`👤 Customer: ${fullCustomerName} | Phone: ${phone || 'N/A'}`);

        // 💾 Log WooCommerce Order Webhook to MySQL
        await logWebhookPayload({
            source: 'woocommerce',
            eventType: wcTopic || `order.${status}`,
            orderId: orderId,
            recipient: phone,
            payload: body
        });

        // Trigger WhatsApp Notification
        if (phone && (wcTopic === 'order.created' || status === 'processing' || status === 'pending')) {
            sendWhatsAppTemplateNotification(phone, customerFirstName, orderId, total);
        }

        return res.status(200).send('WooCommerce Event Processed');
    }

    // 3. Meta WhatsApp Inbound Webhook Processing
    if (body && body.object === 'whatsapp_business_account') {
        // 💾 Log WhatsApp Inbound Callback to MySQL
        await logWebhookPayload({
            source: 'whatsapp_inbound',
            eventType: 'incoming_message_or_status',
            payload: body
        });

        return res.sendStatus(200);
    }

    // Catch-all fallthrough log
    await logWebhookPayload({
        source: 'generic',
        eventType: 'unknown',
        payload: body
    });

    return res.status(200).send('Payload Logged');
}

// Meta Webhook Verification Challenge (GET)
app.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === WEBHOOK_VERIFY_TOKEN) {
        console.log('✅ Meta Webhook Verification successful.');
        return res.status(200).type('text/plain').send(String(challenge));
    }
    return res.sendStatus(403);
});

app.post('/webhook', handleWebhookPayload);
app.post('/', handleWebhookPayload);

app.listen(PORT, () => console.log(`🚀 Webhook server listening on port ${PORT}`));