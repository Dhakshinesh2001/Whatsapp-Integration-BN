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
    WC_WEBHOOK_SECRET,
    WC_STORE_URL = 'https://beginnersnest.in',
    WC_REST_API_CONSUMER_KEY,
    WC_REST_API_CONSUMER_SECRET,
    DEFAULT_COUNTRY_CODE = '91'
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
 * Helper: Formats raw phone number to valid E.164 standard without '+' for Meta WhatsApp API.
 */
function formatPhoneNumber(phone, defaultCountryCode = '91') {
    if (!phone) return null;

    let cleaned = String(phone).replace(/\D/g, '');
    cleaned = cleaned.replace(/^0+/, '');

    if (cleaned.length === 10) {
        cleaned = `${defaultCountryCode}${cleaned}`;
    }

    if (cleaned.length < 11 || cleaned.length > 15) {
        console.warn(`⚠️ Invalid phone number length for "${phone}": formatted as "${cleaned}"`);
        return null;
    }

    return cleaned;
}

/**
 * Helper: Safely Verify WooCommerce Webhook Signature
 */
function verifyWooCommerceSignature(req) {
    if (!WC_WEBHOOK_SECRET) return true;
    const signatureHeader = req.headers['x-wc-webhook-signature'];
    if (!signatureHeader || !req.rawBody) return false;

    try {
        const expectedSignature = crypto
            .createHmac('sha256', WC_WEBHOOK_SECRET)
            .update(req.rawBody)
            .digest('base64');

        const sigBuffer = Buffer.from(signatureHeader, 'utf8');
        const expectedBuffer = Buffer.from(expectedSignature, 'utf8');

        if (sigBuffer.length !== expectedBuffer.length) {
            return false;
        }

        return crypto.timingSafeEqual(sigBuffer, expectedBuffer);
    } catch (err) {
        console.error('Signature verification error:', err.message);
        return false;
    }
}

/**
 * Helper: Fetch Order Data and Send WhatsApp Notification
 */
async function sendWhatsAppTemplateNotificationWithRestApiCall(toPhone, old_status, status, orderId, name) {
    if (!WA_PHONE_NUMBER_ID || !WA_ACCESS_TOKEN) {
        console.warn('⚠️ WhatsApp credentials missing in .env; skipping message.');
        return;
    }

    const formattedPhone = formatPhoneNumber(toPhone, DEFAULT_COUNTRY_CODE);
    if (!formattedPhone) {
        console.warn(`⚠️ Invalid or missing phone number (${toPhone}) for Order #${orderId}; skipping WhatsApp message.`);
        return;
    }

    const url = `https://graph.facebook.com/v22.0/${WA_PHONE_NUMBER_ID}/messages`;

    let payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: formattedPhone,
        type: 'template',
        template: {
            name: '',
            language: { code: 'en_US' },
            components: []
        }
    };

    try {
        // Fetch order details from WooCommerce REST API
        const orderResponse = await axios.get(`${WC_STORE_URL}/wp-json/wc/v3/orders/${orderId}`, {
            params: {
                consumer_key: WC_REST_API_CONSUMER_KEY,
                consumer_secret: WC_REST_API_CONSUMER_SECRET,
            },
            timeout: 8000
        });
        const orderData = orderResponse.data;

        // 1. ORDER CONFIRMATION
        if (status === 'processing' && old_status !== status) {
            payload.template.name = process.env.WA_TEMPLATE_ORDER_CONFIRMATION;
            payload.template.language.code = 'en_US';
            payload.template.components = [
                {
                    type: 'body',
                    parameters: [
                        { type: 'text', parameter_name: 'name', text: name },
                        { type: 'text', parameter_name: 'order_number', text: String(orderId) }
                    ]
                },
                {
                    type: 'button',
                    sub_type: 'url',
                    index: '0',
                    parameters: [
                        { type: 'text', parameter_name: 'order_number', text: String(orderId) }
                    ]
                }
            ];
        }

        // 2. ORDER SHIPPED
        else if ((status === 'shipped' || status === 'completed') && old_status === 'processing') {
            const awb = orderData.meta_data?.find(item => item.key === 'awb')?.value;
            const track_url = orderData.meta_data?.find(item => item.key === 'track_url')?.value;

            if (awb && track_url) {
                // Shiprocket / Standard AWB
                payload.template.name = process.env.WA_TEMPLATE_ORDER_SHIPPED_SHIPROCKET;
                payload.template.language.code = 'en_US';
                payload.template.components = [
                    {
                        type: 'body',
                        parameters: [
                            { type: 'text', parameter_name: 'name', text: name },
                            { type: 'text', parameter_name: 'order_number', text: String(orderId) },
                            { type: 'text', parameter_name: 'tracking_number', text: String(awb) }
                        ]
                    },
                    {
                        type: 'button',
                        sub_type: 'url',
                        index: '0',
                        parameters: [
                            { type: 'text', parameter_name: 'awb_number', text: String(awb) }
                        ]
                    }
                ];
            } else {
                // Non-Shiprocket (Advanced Shipment Tracking plugin fallback)
                let tracking = null;
                try {
                    const shipmentResponse = await axios.get(`${WC_STORE_URL}/wp-json/wc/v3/orders/${orderId}/shipment-trackings`, {
                        params: {
                            consumer_key: WC_REST_API_CONSUMER_KEY,
                            consumer_secret: WC_REST_API_CONSUMER_SECRET,
                        },
                        timeout: 8000
                    });
                    tracking = Array.isArray(shipmentResponse.data) ? shipmentResponse.data[0] : null;
                } catch (shipmentErr) {
                    console.warn(`⚠️ Could not fetch AST tracking data for order #${orderId}: ${shipmentErr.message}`);
                }

                if (tracking) {
                    const provider = tracking.tracking_provider;
                    const trackingNum = tracking.tracking_number;

                    const providerTemplates = {
                        'Shree Anjani Courier': { name: process.env.WA_TEMPLATE_ORDER_SHIPPED_ANJANI, lang: 'en_US', hasButton: true },
                        'DTDC': { name: process.env.WA_TEMPLATE_ORDER_SHIPPED_DTDC, lang: 'en', hasButton: false },
                        'India Post': { name: process.env.WA_TEMPLATE_ORDER_SHIPPED_INDIA_POST, lang: 'en', hasButton: false },
                        'Franch Express': { name: process.env.WA_TEMPLATE_ORDER_SHIPPED_FRANCH_EXPRESS, lang: 'en', hasButton: false }
                    };

                    const matchedProvider = providerTemplates[provider];

                    if (matchedProvider) {
                        payload.template.name = matchedProvider.name;
                        payload.template.language.code = matchedProvider.lang;

                        payload.template.components = [
                            {
                                type: 'body',
                                parameters: [
                                    { type: 'text', parameter_name: 'name', text: name },
                                    { type: 'text', parameter_name: 'order_number', text: String(orderId) },
                                    ...(matchedProvider.hasButton ? [] : [{ type: 'text', parameter_name: 'tracking_number', text: String(trackingNum) }])
                                ]
                            }
                        ];

                        if (matchedProvider.hasButton) {
                            payload.template.components.push({
                                type: 'button',
                                sub_type: 'url',
                                index: '0',
                                parameters: [
                                    { type: 'text', parameter_name: 'awb_number', text: String(trackingNum) }
                                ]
                            });
                        }
                    }
                }
            }
        }

        // 3. ORDER DELIVERED
        else if (status === 'delivered') {
            payload.template.name = process.env.WA_TEMPLATE_ORDER_DELIVERED;
            payload.template.language.code = 'en';
            payload.template.components = [
                {
                    type: 'body',
                    parameters: [
                        { type: 'text', parameter_name: 'name', text: name },
                        { type: 'text', parameter_name: 'order_number', text: String(orderId) }
                    ]
                }
            ];
        }

        // Check if a template matched
        if (!payload.template.name) {
            console.log(`ℹ️ No matching template condition for status: "${status}" (Old Status: "${old_status}"). Skipping WhatsApp message.`);
            return;
        }

        const response = await axios.post(url, payload, {
            headers: {
                'Authorization': `Bearer ${WA_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            timeout: 8000
        });

        console.log(`✅ WhatsApp notification sent to ${formattedPhone}. Message ID: ${response.data.messages?.[0]?.id}`);

        await logWhatsAppPayload({
            recipient: formattedPhone,
            payload: { request: payload, response: response.data || null },
            statusCode: response.status,
            orderId: orderId
        });

        if (process.env.DK_DUPLICATE_NUMBER) {
            console.log("duplicating");
            payload.to = process.env.DK_DUPLICATE_NUMBER;
            try {
               const res = await axios.post(url, payload, {
                    headers: {
                        'Authorization': `Bearer ${WA_ACCESS_TOKEN}`,
                        'Content-Type': 'application/json'
                    },
                    timeout: 8000
                });

                console.log(`✅ WhatsApp notification sent to Dhakshinesh. Message ID: ${res.data.messages?.[0]?.id}`,"status:",res.status);
            }
            catch (error) {
                const errData = error.response?.data || error.message;
                console.error('❌ Failed to process or send WhatsApp message:', errData);
            }
        }

    } catch (error) {
        const errData = error.response?.data || error.message;
        console.error('❌ Failed to process or send WhatsApp message:', errData);

        await logWhatsAppPayload({
            recipient: formattedPhone,
            payload: { request: payload, error: errData },
            statusCode: error.response?.status || 500,
            errorMessage: typeof errData === 'object' ? JSON.stringify(errData) : errData,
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
    if (wcTopic || (body && (body.order_id || body.id) && body.billing)) {
        if (!verifyWooCommerceSignature(req)) {
            console.error('⛔ Invalid WooCommerce Webhook Signature.');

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

        const orderId = body.order_id || body.id;
        const status = body.status;
        const old_status = body.old_status;
        const customerFirstName = body.billing?.first_name || 'Customer';
        const customerLastName = body.billing?.last_name || '';
        const fullCustomerName = `${customerFirstName} ${customerLastName}`.trim();
        const phone = body.billing?.phone;

        console.log(`🛒 Order #${orderId} - Status: ${status} (Old Status: ${old_status || 'N/A'})`);
        console.log(`👤 Customer: ${fullCustomerName} | Phone: ${phone || 'N/A'}`);

        await logWebhookPayload({
            source: 'woocommerce',
            eventType: wcTopic || `order.${status}`,
            orderId: orderId,
            recipient: phone,
            payload: body
        });

        // Trigger WhatsApp Notification asynchronously
        if (phone) {
            sendWhatsAppTemplateNotificationWithRestApiCall(phone, old_status, status, orderId, fullCustomerName)
                .catch(err => console.error('Background Execution Error:', err));
        }

        return res.status(200).send('WooCommerce Event Processed');
    }

    // 3. Meta WhatsApp Inbound Webhook Processing
    if (body && body.object === 'whatsapp_business_account') {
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