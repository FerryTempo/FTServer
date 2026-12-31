/**
 * OpenWeather.js
 * ============
 * Handling Open Weather data for the specified cities that we are interested in.
 *
 * WSDOT JSON data specification is located here:
 * https://www.wsdot.wa.gov/ferries/api/vessels/rest/help/operations/GetAllVesselLocations#response-json
 */
import fetch from 'node-fetch';
import cityLocations from '../data/CityLocations.js';
import Logger from './Logger.js';
import { isSolstice, isEquinox } from './Utils.js';
import aqiBreakpoints from '../data/AQIBreakpoints.js';
import { estimateSnowDepth } from './weather/Conditions.js';

// A hung request must not stay open: the fetch can repeat every 10 minutes.
const OPENWEATHER_TIMEOUT_MS = 15000;

const logger = new Logger();

// for some reason, OpenWeather doesn't convert all fields to imperial units "For temperature in Fahrenheit and wind speed in miles/hour, use units=imperial"
const m_to_miles = 0.000621371;
const mm_to_inches = 0.0393701;
const mbar_to_inHg = 0.029529983071445;

// OpenWeather reports every pollutant in μg/m3, but the EPA breakpoints for gases are in ppb (CO in ppm).
// μg/m3 per ppb is the molecular weight / 24.45 (25 °C, 1 atm).
const O3_UGM3_PER_PPB = 48.00 / 24.45;
const NO2_UGM3_PER_PPB = 46.01 / 24.45;
const SO2_UGM3_PER_PPB = 64.07 / 24.45;
const CO_UGM3_PER_PPM = 28.01 / 24.45 * 1000;
const MAX_AQI = 500;

async function fetchJson(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(OPENWEATHER_TIMEOUT_MS)});
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  return response.json();
}

/**
 * Get the open weather data for the specified cities. This makes two calls to the OpenWeather API per city, one for
 * the weather data and one for the air quality data. A city whose weather can't be fetched is left out, so it doesn't
 * hold back the others. Without air quality data, a city's weather is still returned.
 * @param {Function} fetchJsonFn - (url) => JSON (tests).
 * @param {object[]} cities - The cities to fetch.
 * @return {Promise<object[]>} The cities that were fetched.
 */
export const getOpenWeatherData = async function(fetchJsonFn = fetchJson, cities = cityLocations) {
  const responses = await Promise.all(
    cities.map(async (city) => {
      const query = `lat=${city.latitude}&lon=${city.longitude}&appid=${process.env.OPENWEATHER_KEY}`;
      const [weather, airQuality] = await Promise.allSettled([
        fetchJsonFn(`https://api.openweathermap.org/data/3.0/onecall?exclude=minutely,alerts&units=imperial&${query}`),
        fetchJsonFn(`https://api.openweathermap.org/data/2.5/air_pollution?${query}`),
      ]);
      if (weather.status === 'rejected') {
        logger.error(`Weather fetch failed for ${city.cityName}: ${weather.reason.message}`);
        return null;
      }
      if (airQuality.status === 'rejected') {
        logger.error(`Air quality fetch failed for ${city.cityName}: ${airQuality.reason.message}`);
      }

      return {
        ...weather.value,
        cityName: city.cityName,
        airQuality: airQuality.status === 'fulfilled' ? airQuality.value : null,
      };
    })
  );

  return responses.filter((city) => city !== null);
};

// Truncate to the precision the EPA breakpoints use, so no concentration falls between two of them. The epsilon keeps
// floating point from turning 35.5 into 35.4.
function truncate(value, decimals) {
  const scale = 10 ** decimals;
  return Math.floor((value * scale) + 1e-6) / scale;
}

// The index for one pollutant. Below its first breakpoint (1-hour ozone starts at 125 ppb) it has none.
function calculateAQI(concentration, breakpoints) {
  const bp = breakpoints.find(({ C_high }) => concentration <= C_high);
  if (bp === undefined) {
    return breakpoints[breakpoints.length - 1].I_high;
  }
  if (concentration < bp.C_low) {
    return 0;
  }
  return ((bp.I_high - bp.I_low) / (bp.C_high - bp.C_low)) * (concentration - bp.C_low) + bp.I_low;
}

/**
 * Compute the US AQI: the worst index of any pollutant, at most 500. These are current concentrations rather than the
 * 8 and 24 hour averages the EPA uses, so the result reacts faster than an official AQI.
 * @param {object} components - OpenWeather's concentrations in μg/m3. "no" and "nh3" have no US AQI.
 * @return {number|null} The AQI, or null without any usable pollutant.
 */
export function computeUSAQI(components) {
  const toBreakpointUnits = {
    pm2_5: (value) => truncate(value, 1),
    pm10: (value) => truncate(value, 0),
    o3: (value) => truncate(value / O3_UGM3_PER_PPB, 0),
    no2: (value) => truncate(value / NO2_UGM3_PER_PPB, 0),
    so2: (value) => truncate(value / SO2_UGM3_PER_PPB, 0),
    co: (value) => truncate(value / CO_UGM3_PER_PPM, 1),
  };
  // Ozone has separate 1 hour and 8 hour breakpoints.
  const tables = {o3: ['o3_8h', 'o3_1h']};

  let aqi = null;
  for (const [pollutant, convert] of Object.entries(toBreakpointUnits)) {
    const value = components?.[pollutant];
    // OpenWeather sometimes reports a negative placeholder for a pollutant it has no value for.
    if (!Number.isFinite(value) || value < 0) {
      continue;
    }
    for (const table of tables[pollutant] ?? [pollutant]) {
      const pollutantAqi = calculateAQI(convert(value), aqiBreakpoints[table]);
      logger.debug(`Pollutant: ${table}, Concentration: ${value} μg/m3, AQI: ${pollutantAqi}`);
      aqi = Math.max(aqi ?? 0, pollutantAqi);
    }
  }

  return aqi === null ? null : Math.min(Math.round(aqi), MAX_AQI);
}

/**
 * Compute a weather condition based on the OpenWeather weather ID
 * @param {*} weatherId
 * @returns 
 */
function getWeatherCondition(weatherId) {
  if (weatherId == 800) {
    return 1;
  } else if (weatherId > 800 && weatherId < 804) {
    return 2;
  } else if (weatherId == 804) {
    return 3;
  } else if (weatherId >= 300 && weatherId < 400) {
    return 4;
  } else if (weatherId >= 500 && weatherId < 600) {
    return 5;
  } else if  (weatherId >= 200 && weatherId < 300) {
    return 6;
  } else if (weatherId >= 600 && weatherId < 700) {
    return 7;
  } else if (weatherId >= 900) {
    return 8;
  } else if (weatherId == 741) {
    return 9;
  } else if (weatherId == 711) {
    return 10;
  } else {
    // default to 0
    return 0;
  }
}

// Two decimals as a string, or null when the source value was missing.
function toFixedOrNull(value) {
  return Number.isFinite(value) ? value.toFixed(2) : null;
}

/**
 * convert the dataset received from OpenWeather into a JSON format that is easier to work with
 * on our client. A value OpenWeather left out is null, never 0 or NaN. A city that can't be processed is left out.
 * @param {*} openWeather 
 * @returns 
 */
export const processOpenWeatherData = function(openWeather) {
  const weatherData = {};
  // Process the weather data
  openWeather.forEach((city) => {
    try {
      weatherData[city.cityName] = processCity(city);
    } catch (error) {
      logger.error(`Weather processing failed for ${city.cityName}: ${error.stack}`);
    }
  });

  return weatherData;
};

function processCity(city) {
  const visibility = city.current.visibility;
  const timeZone = city.timezone;
  const weather = {
    'timestamp': city.current.dt,
    'astronomical': {
      'sunrise': city.daily[0].sunrise,
      'sunset': city.daily[0].sunset,
      'moonrise': city.daily[0].moonrise || null,  // some days have no moonrise or no moonset
      'moonset': city.daily[0].moonset || null,
      'moon_phase': city.daily[0].moon_phase,
      'solstice' : isSolstice(city.current.dt, timeZone),
      'equinox' : isEquinox(city.current.dt, timeZone),
    },
    'weather': {
      'temp': city.current.temp,
      'feels_like': city.current.feels_like,
      'humidity': city.current.humidity,
      'pressure': toFixedOrNull(city.current.pressure * mbar_to_inHg),
      'uvi': city.current.uvi,
      'visibility': toFixedOrNull(visibility * m_to_miles),
      'wind_speed': city.current.wind_speed,
      'weather_id': city.current.weather[0].id,
      'condition': getWeatherCondition(city.current.weather[0].id),
      'bluebird' : (city.current.weather[0].id == 800 && (visibility * m_to_miles) > 6),
      'forecast': {},
      'aqi': computeUSAQI(city.airQuality?.list?.[0]?.components),
    },
  };
  // process hourly data, for the first 24 hours, looking for snow and summing its depth
  let snow = false;
  let snowfall = 0;
  for (let i = 0; i < 24; i++) {
    // any instance of snow in the upcoming 24 hours will be flagged as snow
    if (snow == false && city.hourly[i].weather[0].id >= 600 && city.hourly[i].weather[0].id < 700) {
      snow = true;
    }
    // OpenWeather gives snow as melted water, and leaves it out of an hour without any
    if (city.hourly[i].snow) {
      snowfall += estimateSnowDepth(city.hourly[i].snow['1h'], (city.hourly[i].temp - 32) * 5 / 9);
    }
  }
  weather.weather.forecast.snowIn24 = snow;
  weather.weather.forecast.precipitation = (snowfall * mm_to_inches).toFixed(2);

  // look at the next six hours to determine if the pressure is trending upward or downward
  let pressureTrend = 0;
  for (let i = 0; i < 6; i++) {
    pressureTrend += (city.hourly[i+1].pressure - city.hourly[i].pressure);
  }
  if (pressureTrend != 0) {
    weather.weather.forecast.pressureTrend = pressureTrend/6 > 0 ? 1 : -1;
  } else {
    weather.weather.forecast.pressureTrend = 0;
  }
  return weather;
}
