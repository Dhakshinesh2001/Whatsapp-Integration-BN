require('dotenv').config();
const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const { WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN, WEBHOOK_VERIFY_TOKEN } = process.env;

// 1. ENDPOINT TO SEND A MESSAGE
// app.post('/send', async (req, res) => {
//     const { to, message } = req.body;

//     if (!to || !message) {
//         return res.status(400).json({ error: "Missing 'to' (phone number) or 'message' text." });
//     }

//     try {
//         const url = `https://graph.facebook.com/v22.0/${WA_PHONE_NUMBER_ID}/messages`;
        
//         const payload = {
//             messaging_product: "whatsapp",
//             recipient_type: "individual",
//             to: to, // Format: Country code + number without '+' (e.g., 14155551234)
//             type: "text",
//             text: { body: message }
//         };

//         const response = await axios.post(url, payload, {
//             headers: {
//                 'Authorization': `Bearer ${WA_ACCESS_TOKEN}`,
//                 'Content-Type': 'application/json'
//             }
//         });

//         res.status(200).json({ success: true, data: response.data });
//     } catch (error) {
//         console.error("Error sending message:", error.response?.data || error.message);
//         res.status(500).json({ success: false, error: error.response?.data || error.message });
//     }
// });

// 2. WEBHOOK VERIFICATION (Meta uses this GET request once when configuring)
app.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === WEBHOOK_VERIFY_TOKEN) {
        console.log('Webhook successfully verified by Meta!');
        return res.status(200).send(challenge);
    }
    
    return res.sendStatus(403);
});

// 3. WEBHOOK RECEIVER (Meta delivers incoming messages here)
app.post('/webhook', (req, res) => {
    const body = req.body;

    // Check if it's a valid WhatsApp webhook payload
    if (body.object === 'whatsapp_business_account') {
        if (body.entry && body.entry[0].changes && body.entry[0].changes[0].value.messages) {
            const messageObj = body.entry[0].changes[0].value.messages[0];
            const from = messageObj.from; // Sender phone number
            const type = messageObj.type;

            if (type === 'text') {
                const textBody = messageObj.text.body;
                console.log(`\n📩 New Message received from ${from}: "${textBody}"`);
                
                // Optional: Put logic here to auto-respond or trigger custom tasks
            }
        }
        return res.sendStatus(200);
    }
    
    return res.sendStatus(404);
});

app.get('/Dhakshinesh-dummy-end-point',async (req, res) => {
    res.port = PORT;
    res.dumyyAPI = WA_PHONE_NUMBER_ID;
    console.log('Endpoint reached');
    const response  = await axios.get("https://beginnersnest.in/wp-json/wc/v3/orders/6669",{params: {
                consumer_key: process.env.REST_API_CONSUMER_KEY,
                consumer_secret: process.env.REST_API_CONSUMER_SECRET
            }})
    return res.send({port: res.port, wapid: WA_PHONE_NUMBER_ID, reponse: response.data});
})
app.listen(PORT, () => console.log(`🚀 Temporary WhatsApp server listening on port ${PORT}  ${WA_PHONE_NUMBER_ID}`));


    

