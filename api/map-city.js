// The iPhone renders the image. This route exposes only the established city resolver.
import { authorizeLocation, locationErrorStatus } from '../lib/location/shared.js';
import { resolveMapCity } from '../lib/location/map-city.js';

export default async function handler(req, res) {
  const started=Date.now();
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  try {
    const credentials = /^Bearer ([^\s]+)$/.exec(req.headers.authorization || '');
    if (!credentials) return res.status(403).end();
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const params = new URL('https://city.invalid');
    params.searchParams.set('location_key', credentials[1]);
    params.searchParams.set('lat', typeof body?.lat === 'string' ? body.lat : '');
    params.searchParams.set('lon', typeof body?.lon === 'string' ? body.lon : '');
    const point = authorizeLocation(params, {
      HOME_GLASS_LOCATION_ACCESS_TOKEN: process.env.HOME_GLASS_MAP_FILE_ACCESS_TOKEN || process.env.WIDGY_MAP_FILE_ACCESS_TOKEN
    }, {requireProvider: false});
    const result = await resolveMapCity(point);
    // State only: never log coordinates, city names, tokens or provider errors.
    // Without this line a missing map city name is invisible in runtime logs.
    try { console.info(JSON.stringify({event:'map_city_v1',state:result.state,
      cityAvailable:!!result.city,elapsedMs:Date.now()-started})); } catch {}
    return res.status(200).json({...point, city: result.city, state: result.state});
  } catch (error) {
    try { console.info(JSON.stringify({event:'map_city_v1',state:'REJECTED',
      cityAvailable:false,elapsedMs:Date.now()-started})); } catch {}
    return res.status(error instanceof SyntaxError ? 400 : locationErrorStatus(error)).end();
  }
}
