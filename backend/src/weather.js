const axios = require('axios');

const OPENWEATHER_KEY = process.env.OPENWEATHER_API_KEY;

// helper: get current weather + tomorrow forecast (One Call API could be used,
// but for clarity we use Current Weather and 1-day forecast via One Call if needed)
async function getWeatherForCity(city) {
  if (!OPENWEATHER_KEY) throw new Error('OpenWeather API key not set');

  // 1) Get coordinates for city (use Geocoding API)
  const geoUrl = `http://api.openweathermap.org/geo/1.0/direct?q=${encodeURIComponent(city)}&limit=1&appid=${OPENWEATHER_KEY}`;
  const geoResp = await axios.get(geoUrl).catch(e => { throw new Error('Geocoding failed'); });
  if (!geoResp.data || geoResp.data.length === 0) {
    const err = new Error('City not found');
    err.code = 'CITY_NOT_FOUND';
    throw err;
  }
  const { lat, lon, name, country } = geoResp.data[0];

  // 2) Current weather
  const currentUrl = `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&units=metric&appid=${OPENWEATHER_KEY}`;
  const currentResp = await axios.get(currentUrl).catch(e => { throw new Error('Current weather fetch failed'); });

  // 3) Daily forecast (get tomorrow)
const onecallUrl = `https://api.openweathermap.org/data/3.0/onecall?lat=${lat}&lon=${lon}&exclude=minutely,hourly,alerts&units=metric&appid=${OPENWEATHER_KEY}`;

  const onecallResp = await axios.get(onecallUrl).catch(e => { /* not fatal */ null });

  const current = currentResp.data;
  const tomorrow = onecallResp && onecallResp.data && onecallResp.data.daily && onecallResp.data.daily[1];

  return {
    city: `${name}, ${country}`,
    current: {
      temp: current.main.temp,
      description: current.weather[0].description,
      feels_like: current.main.feels_like,
      humidity: current.main.humidity
    },
    tomorrow: tomorrow ? {
      temp_min: tomorrow.temp.min,
      temp_max: tomorrow.temp.max,
      pop: tomorrow.pop, // probability of precipitation (0-1)
      description: (tomorrow.weather && tomorrow.weather[0] && tomorrow.weather[0].description) || ''
    } : null
  };
}

module.exports = { getWeatherForCity };
    