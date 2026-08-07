require('dotenv').config();
const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const { logWebhookPayload, logWhatsAppPayload } = require('./db');
const { stat } = require('fs');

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

async function sendWhatsAppTemplateNotificationWithRestApiCall(toPhone, old_status, status, orderId, name) {
    if (!WA_PHONE_NUMBER_ID || !WA_ACCESS_TOKEN) {
        console.warn('⚠️ WhatsApp credentials missing in .env; skipping message.');
        return;
    }

    const formattedPhone = String(toPhone).replace(/\D/g, '');
    const url = `https://graph.facebook.com/v22.0/${WA_PHONE_NUMBER_ID}/messages`;
    const orderData = await axios.get(`https://beginnersnest.in/wp-json/wc/v3/orders/${orderId}`, {
        // Axios appends this as ?role=admin&active=true to the URL
        params: {
            consumer_key: process.env.WC_REST_API_CONSUMER_KEY,
            consumer_secret: process.env.WC_REST_API_CONSUMER_SECRET,
        }
    });

    // console.log( "ORDER DATA", orderData );
    //SHIPPED NOTIFICATION
    let template_name;
    let template_lang;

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
    //ORDER PLACED
    if ((status === 'processing') && old_status !== status) {
        template_name = process.env.WA_TEMPLATE_ORDER_CONFIRMATION;
        template_lang = 'en_US';
        payload.template.name = process.env.WA_TEMPLATE_ORDER_CONFIRMATION;
        payload.template.language.code = 'en_US';
        payload.template.components = [
            {
                type: 'body',
                "parameters": [
                    {
                        "type": "text",
                        "parameter_name": "name",
                        "text": name// https://beginnersnest.in/my-account/view-order/6669/
                    },
                    {
                        "type": "text",
                        "parameter_name": "order_number",
                        "text": orderId
                    }
                ]
            },
            {
                type: "button",
                sub_type: "url",
                index: "0", // 0 corresponds to the first button in your template
                parameters: [
                    {
                        type: "text",
                        parameter_name: "order_number", // Match the URL variable name from Meta Manager
                        text: orderId
                    }
                ]
            }
        ];

    }

    //ORDER SHIPPED
    else if ((status === 'shipped' || status === 'completed') && old_status === 'processing') {

        const awb = orderData.data.meta_data.find(item => item.key === 'awb')?.value;
        //   console.log("AWB:",awb);
        const track_url = orderData.data.meta_data.find(item => item.key === 'track_url')?.value;
        //   console.log("track_url:", track_url);

        if (awb && track_url) {
            template_lang = 'en_US'
            template_name = process.env.WA_TEMPLATE_ORDER_SHIPPED_SHIPROCKET;
            payload.template.name = process.env.WA_TEMPLATE_ORDER_SHIPPED_SHIPROCKET;
            payload.template.language.code = 'en_US';
            payload.template.components = [
                {
                    type: 'body',
                    "parameters": [
                        {
                            "type": "text",
                            "parameter_name": "name",
                            "text": name// https://beginnersnest.in/my-account/view-order/6669/
                        },
                        {
                            "type": "text",
                            "parameter_name": "order_number",
                            "text": orderId
                        },
                        {
                            "type": "text",
                            "parameter_name": "tracking_number",
                            "text": awb
                        }

                    ]
                },
                {
                    type: "button",
                    sub_type: "url",
                    index: "0", // 0 corresponds to the first button in your template
                    parameters: [
                        {
                            type: "text",
                            parameter_name: "awb_number", // Match the URL variable name from Meta Manager
                            text: awb
                        }
                    ]
                }
            ];

        }
        else {//NON SHIPROCKET
            const shipmentData = await axios.get(`https://beginnersnest.in/wp-json/wc/v3/orders/${orderId}/shipment-trackings`,
                {
                    params: {
                        consumer_key: process.env.WC_REST_API_CONSUMER_KEY,
                        consumer_secret: process.env.WC_REST_API_CONSUMER_SECRET,
                    }
                });

            if (shipmentData.data) {
                if (shipmentData.data[0].tracking_provider === 'Shree Anjani Courier') {
                    template_lang = 'en_US';
                    template_name = 'bn_order_shipped_anjani';
                    payload.template.name = process.env.WA_TEMPLATE_ORDER_SHIPPED_ANJANI;
                    payload.template.language.code = 'en_US';
                    payload.template.components = [
                        {
                            type: 'body',
                            "parameters": [
                                {
                                    "type": "text",
                                    "parameter_name": "name",
                                    "text": name// https://beginnersnest.in/my-account/view-order/6669/
                                },
                                {
                                    "type": "text",
                                    "parameter_name": "order_number",
                                    "text": orderId
                                },
                                // {
                                //     "type": "text",
                                //     "parameter_name": "tracking_number",
                                //     "text": awb
                                // }

                            ]
                        },
                        {
                            type: "button",
                            sub_type: "url",
                            index: "0", // 0 corresponds to the first button in your template
                            parameters: [
                                {
                                    type: "text",
                                    parameter_name: "awb_number", // Match the URL variable name from Meta Manager
                                    text: shipmentData.data.tracking_number
                                }
                            ]
                        }
                    ];

                }
                else if (shipmentData.data[0].tracking_provider === 'DTDC') {
                    template_lang = 'en';
                    template_name = 'bn_order_shipped_dtdc';
                    payload.template.name = process.env.WA_TEMPLATE_ORDER_SHIPPED_DTDC;
                    payload.template.language.code = 'en';
                    payload.template.components = [
                        {
                            type: 'body',
                            "parameters": [
                                {
                                    "type": "text",
                                    "parameter_name": "name",
                                    "text": name// https://beginnersnest.in/my-account/view-order/6669/
                                },
                                {
                                    "type": "text",
                                    "parameter_name": "order_number",
                                    "text": orderId
                                },
                                {
                                    "type": "text",
                                    "parameter_name": "tracking_number",
                                    "text": shipmentData.data.tracking_number
                                }

                            ]
                        },
                        // {
                        //     type: "button",
                        //     sub_type: "url",
                        //     index: "0", // 0 corresponds to the first button in your template
                        //     parameters: [
                        //         {
                        //             type: "text",
                        //             parameter_name: "awb_number", // Match the URL variable name from Meta Manager
                        //             text: shipmentData.data.tracking_number
                        //         }
                        //     ]
                        // }
                    ];

                }
                else if (shipmentData.data[0].tracking_provider === 'India Post') {
                    template_lang = 'en';
                    template_name = 'bn_order_shipped_indiapost';
                    payload.template.name = process.env.WA_TEMPLATE_ORDER_SHIPPED_INDIA_POST;
                    payload.template.language.code = 'en';
                    payload.template.components = [
                        {
                            type: 'body',
                            "parameters": [
                                {
                                    "type": "text",
                                    "parameter_name": "name",
                                    "text": name// https://beginnersnest.in/my-account/view-order/6669/
                                },
                                {
                                    "type": "text",
                                    "parameter_name": "order_number",
                                    "text": orderId
                                },
                                {
                                    "type": "text",
                                    "parameter_name": "tracking_number",
                                    "text": shipmentData.data.tracking_number
                                }

                            ]
                        },
                        // {
                        //     type: "button",
                        //     sub_type: "url",
                        //     index: "0", // 0 corresponds to the first button in your template
                        //     parameters: [
                        //         {
                        //             type: "text",
                        //             parameter_name: "awb_number", // Match the URL variable name from Meta Manager
                        //             text: shipmentData.data.tracking_number
                        //         }
                        //     ]
                        // }
                    ];

                }else if (shipmentData.data[0].tracking_provider === 'Franch Express') {
                    template_lang = 'en';
                    template_name = 'bn_order_shipped_franch_express';
                    payload.template.name = process.env.WA_TEMPLATE_ORDER_SHIPPED_FRANCH_EXPRESS;
                    payload.template.language.code = 'en';
                    payload.template.components = [
                        {
                            type: 'body',
                            "parameters": [
                                {
                                    "type": "text",
                                    "parameter_name": "name",
                                    "text": name// https://beginnersnest.in/my-account/view-order/6669/
                                },
                                {
                                    "type": "text",
                                    "parameter_name": "order_number",
                                    "text": orderId
                                },
                                {
                                    "type": "text",
                                    "parameter_name": "tracking_number",
                                    "text": shipmentData.data.tracking_number
                                }

                            ]
                        },
                        // {
                        //     type: "button",
                        //     sub_type: "url",
                        //     index: "0", // 0 corresponds to the first button in your template
                        //     parameters: [
                        //         {
                        //             type: "text",
                        //             parameter_name: "awb_number", // Match the URL variable name from Meta Manager
                        //             text: shipmentData.data.tracking_number
                        //         }
                        //     ]
                        // }
                    ];

                }
            }
        }
    }

    //ORDER DELIVERED

    else if (status === 'delivered'){
        template_name = process.env.WA_TEMPLATE_ORDER_DELIVERED;
        template_lang = 'en';
        payload.template.name = process.env.WA_TEMPLATE_ORDER_DELIVERED;
        payload.template.language.code = 'en';
        payload.template.components = [
            {
                type: 'body',
                "parameters": [
                    {
                        "type": "text",
                        "parameter_name": "name",
                        "text": name// https://beginnersnest.in/my-account/view-order/6669/
                    },
                    {
                        "type": "text",
                        "parameter_name": "order_number",
                        "text": orderId
                    }
                ]
            },
            // {
            //     type: "button",
            //     sub_type: "url",
            //     index: "0", // 0 corresponds to the first button in your template
            //     parameters: [
            //         {
            //             type: "text",
            //             parameter_name: "order_number", // Match the URL variable name from Meta Manager
            //             text: orderId
            //         }
            //     ]
            // }
        ];
    }

    try {
        const response = await axios.post(url, payload, {
            headers: {
                'Authorization': `Bearer ${WA_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            }
        });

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
                eventType: wcTopic || 'webhookX',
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
        // if (phone && (wcTopic === 'order.created' || status === 'processing' || status === 'pending')) {
        //     sendWhatsAppTemplateNotification(phone, customerFirstName, orderId, total);
        // }

        if (phone && (wcTopic === 'webhookX')) {
            sendWhatsAppTemplateNotificationWithRestApiCall(phone, old_status, status, orderId, fullCustomerName);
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