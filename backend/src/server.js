require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { AccessToken } = require('livekit-server-sdk');
const { getWeatherForCity } = require('./weather');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const LIVEKIT_URL = process.env.LIVEKIT_URL; // base URL, e.g. https://your-livekit.cloud.livekit.io
const LIVEKIT_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_SECRET = process.env.LIVEKIT_API_SECRET;

if (!LIVEKIT_KEY || !LIVEKIT_SECRET) {
  console.warn('LIVEKIT_API_KEY or LIVEKIT_API_SECRET not set — room token endpoints will fail.');
}

// Endpoint: create join token for a user to join a given room
// async /token handler — paste into backend/src/server.js (replace old /token)
app.get('/token', async (req, res) => {
  const { identity = 'user-' + Math.random().toString(36).slice(2,9), room = 'weather-room' } = req.query;

  console.log('>> /token called with', { identity, room });

  console.log('ENV VARS:', {
    LIVEKIT_URL: process.env.LIVEKIT_URL ? 'present' : 'missing',
    LIVEKIT_API_KEY: process.env.LIVEKIT_API_KEY ? 'present' : 'missing',
    LIVEKIT_API_SECRET: process.env.LIVEKIT_API_SECRET ? 'present' : 'missing',
  });

  if (!process.env.LIVEKIT_API_KEY || !process.env.LIVEKIT_API_SECRET) {
    return res.status(500).json({ error: 'LiveKit API key/secret missing on server' });
  }

  try {
    const { AccessToken } = require('livekit-server-sdk');

    const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, { identity });
    at.addGrant({ roomJoin: true, room });

    // await the toJwt() result (some SDK versions return a Promise)
    let token = await at.toJwt();

    // Defensive conversions if needed
    if (Buffer.isBuffer(token)) token = token.toString('utf8');
    else if (typeof token !== 'string') {
      try { token = token.toString(); } catch (e) { token = JSON.stringify(token); }
    }

    console.log('Final token typeof:', typeof token, 'length:', token.length);
    const parts = (token || '').split('.');
    console.log('Token parts count:', parts.length);

    return res.json({ token, url: process.env.LIVEKIT_URL || null, identity, room });
  } catch (err) {
    console.error('Token generation error:', err && (err.stack || err.message || err));
    return res.status(500).json({ error: 'Token generation failed', details: String(err && (err.message || err)) });
  }
});


// Optional REST fallback: POST /weather { "text":"What's the weather in Mumbai?" }
app.post('/weather', async (req, res) => {
  const { text } = req.body;
  if (!text) return res.status(400).json({ error: 'text required' });

  // naive city extraction: look for "in X" or last word
  let city = null;
  const inMatch = text.match(/in ([A-Za-z\s\-]+)/i);
  if (inMatch) city = inMatch[1].trim();
  else {
    const parts = text.trim().split(/\s+/);
    city = parts[parts.length - 1];
  }

  try {
    const w = await getWeatherForCity(city);
    // craft reply
    const reply = craftReply(w, text);
    res.json({ reply, data: w });
  } catch (err) {
    if (err.code === 'CITY_NOT_FOUND') return res.status(404).json({ error: 'City not found' });
    console.error(err);
    res.status(500).json({ error: 'Weather fetch failed' });
  }
});

function craftReply(weatherObj, originalText) {
  const c = weatherObj.current;
  const city = weatherObj.city;
  let text = `The weather in ${city} is currently ${Math.round(c.temp)}°C with ${c.description}. It feels like ${Math.round(c.feels_like)}°C.`;
  if (weatherObj.tomorrow) {
    const t = weatherObj.tomorrow;
    const popPercent = Math.round((t.pop || 0) * 100);
    text += ` Tomorrow there will be a high of ${Math.round(t.temp_max)}°C and a low of ${Math.round(t.temp_min)}°C with a ${popPercent}% chance of precipitation.`;
  }
  return text;
}

app.listen(PORT, () => {
  console.log(`Backend listening on http://localhost:${PORT}`);
});
