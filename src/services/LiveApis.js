import { WORLD_CONFIG, xzToLL } from '../config.js';

/**
 * Non-blocking optional live Norwegian APIs for Byvandring VR · Arendal.
 * Every call has a strict timeout and safe offline fallback so the game ALWAYS starts
 * and stays 100% explorable even if every external API is down or unreachable!
 *
 * Connected live sources:
 * - Entur Vehicle Positions GraphQL (sanntid buss og passasjerbåt)
 * - MET Norway Locationforecast 2.0 (lokalt vær: temperatur, vind, nedbør)
 * - Kartverket Tide API (beregnet og varslet vannstand)
 * - Wikipedia REST API (norske stedsbeskrivelser)
 * - Wikimedia Commons MediaWiki API (geotaggede bybilder med fotograf & lisens)
 * - GBIF Occurrence API + Artsdatabanken Artskart (naturobservasjoner i Arendal)
 * - Geonorge Adresse-API (lokal gate-/adressereferanse innenfor 3 km-radiusen)
 */
export class LiveApis {
  constructor() {
    this.status = {
      entur: 'idle',
      met: 'idle',
      tide: 'idle',
      wiki: 'idle',
      nature: 'idle',
    };
    this.latestWeather = null;
    this.latestTide = null;
    this.latestEntur = [];
    this.wikiCache = new Map();
    this.commonsCache = new Map();
    this.natureCache = null;
    this.addressCache = new Map();
  }

  async _fetchWithTimeout(url, options = {}, timeoutMs = 6000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { ...options, signal: ctrl.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return resp;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 1. Entur Vehicle Positions GraphQL (real-time buses & ferries within Arendal 3 km bbox)
   */
  async fetchEnturVehicles() {
    const north = WORLD_CONFIG.centerLat + 0.028;
    const south = WORLD_CONFIG.centerLat - 0.028;
    const west = WORLD_CONFIG.centerLon - 0.055;
    const east = WORLD_CONFIG.centerLon + 0.055;

    const query = `{
      vehicles(boundingBox: { minLat: ${south}, maxLat: ${north}, minLon: ${west}, maxLon: ${east} }) {
        vehicleId
        mode
        bearing
        speed
        line { publicCode lineName }
        location { latitude longitude }
      }
    }`;

    try {
      const resp = await this._fetchWithTimeout(
        'https://api.entur.io/realtime/v2/vehicles/graphql',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'ET-Client-Name': 'byvandring-vr-arendal-webxr',
          },
          body: JSON.stringify({ query }),
        },
        6500
      );
      const data = await resp.json();
      const vehicles = data?.data?.vehicles || [];
      this.latestEntur = vehicles;
      this.status.entur = 'ok';
      return vehicles;
    } catch {
      this.status.entur = 'offline';
      return [];
    }
  }

  /**
   * 2. MET Norway Locationforecast 2.0 Compact (Arendal weather)
   */
  async fetchWeather() {
    try {
      const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${WORLD_CONFIG.centerLat}&lon=${WORLD_CONFIG.centerLon}`;
      const resp = await this._fetchWithTimeout(url, {}, 5500);
      const data = await resp.json();
      const first = data?.properties?.timeseries?.[0]?.data;
      const details = first?.instant?.details;
      const precip = first?.next_1_hours?.details?.precipitation_amount ?? 0;
      const symbol = first?.next_1_hours?.summary?.symbol_code || 'clearsky_day';
      if (details) {
        this.latestWeather = {
          temp: Math.round(details.air_temperature * 10) / 10,
          wind: Math.round(details.wind_speed * 10) / 10,
          precip,
          symbol,
          live: true,
        };
        this.status.met = 'ok';
        return this.latestWeather;
      }
    } catch {
      this.status.met = 'offline';
    }
    this.latestWeather = { temp: 21.5, wind: 3.4, precip: 0, symbol: 'clearsky_day', live: false };
    return this.latestWeather;
  }

  /**
   * 3. Kartverket Tide API (calculated/forecast sea level for Arendal)
   */
  async fetchTide() {
    try {
      const now = new Date();
      const from = now.toISOString().slice(0, 16);
      const to = new Date(now.getTime() + 60 * 60 * 1000).toISOString().slice(0, 16);
      const url =
        `https://vannstand.kartverket.no/tideapi.php?lat=${WORLD_CONFIG.centerLat}&lon=${WORLD_CONFIG.centerLon}` +
        `&fromtime=${encodeURIComponent(from)}&totime=${encodeURIComponent(to)}` +
        `&datatype=all&refcode=cd&place=Arendal&file=&lang=nb&interval=10&dst=0&tzone=0&tide_request=locationdata`;
      const resp = await this._fetchWithTimeout(url, {}, 5500);
      const xmlText = await resp.text();
      const match = xmlText.match(/value="([-0-9.]+)"/);
      if (match) {
        const cm = parseFloat(match[1]);
        // Normalize relative to mean Arendal chart datum (~40cm)
        const meters = (cm - 40) / 100;
        this.latestTide = { cm: Math.round(cm), meters, live: true };
        this.status.tide = 'ok';
        return this.latestTide;
      }
    } catch {
      this.status.tide = 'offline';
    }
    this.latestTide = { cm: 42, meters: 0.02, live: false };
    return this.latestTide;
  }

  /**
   * 4. Wikipedia REST API (Norwegian landmark summary)
   */
  async fetchWikipediaSummary(wikiTitle) {
    if (!wikiTitle) return null;
    if (this.wikiCache.has(wikiTitle)) return this.wikiCache.get(wikiTitle);
    try {
      const url = `https://no.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wikiTitle)}`;
      const resp = await this._fetchWithTimeout(url, {}, 5000);
      const data = await resp.json();
      const res = {
        extract: data.extract || '',
        thumbnail: data.thumbnail?.source || null,
        url: data.content_urls?.desktop?.page || null,
      };
      this.wikiCache.set(wikiTitle, res);
      this.status.wiki = 'ok';
      return res;
    } catch {
      this.status.wiki = 'offline';
      return null;
    }
  }

  /**
   * 5. Wikimedia Commons MediaWiki API (geotagged Arendal photos with photographer & license)
   */
  async fetchCommonsPhotoNear(lat, lon) {
    const key = `${lat.toFixed(4)}_${lon.toFixed(4)}`;
    if (this.commonsCache.has(key)) return this.commonsCache.get(key);
    try {
      const url =
        `https://commons.wikimedia.org/w/api.php?action=query&generator=geosearch` +
        `&ggscoord=${lat}|${lon}&ggsradius=600&ggslimit=4&ggsnamespace=6` +
        `&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=640&format=json&origin=*`;
      const resp = await this._fetchWithTimeout(url, {}, 5500);
      const data = await resp.json();
      const pages = Object.values(data?.query?.pages || {});
      for (const p of pages) {
        const info = p.imageinfo?.[0];
        if (!info?.thumburl) continue;
        const meta = info.extmetadata || {};
        const stripHtml = (s) => (s || '').replace(/<[^>]+>/g, '').trim();
        const photo = {
          url: info.thumburl,
          title: p.title?.replace(/^File:/, '') || 'Arendal',
          artist: stripHtml(meta.Artist?.value) || 'Wikimedia Commons-bidragsyter',
          license: stripHtml(meta.LicenseShortName?.value) || 'CC BY-SA',
          sourceUrl: info.descriptionurl || '',
        };
        this.commonsCache.set(key, photo);
        return photo;
      }
    } catch {
      // silent fallback
    }
    return null;
  }

  /**
   * 6. GBIF Occurrence API (+ Artsdatabanken Artskart fallback) for local Arendal coastal wildlife
   */
  async fetchLocalNatureObservations() {
    if (this.natureCache) return this.natureCache;
    try {
      const url =
        `https://api.gbif.org/v1/occurrence/search?decimalLatitude=58.445,58.475&decimalLongitude=8.745,8.795` +
        `&mediaType=StillImage&limit=6`;
      const resp = await this._fetchWithTimeout(url, {}, 5500);
      const data = await resp.json();
      const items = [];
      for (const rec of data.results || []) {
        const media = (rec.media || []).find((m) => m.identifier && /^https:\/\//.test(m.identifier));
        if (!media) continue;
        items.push({
          species: rec.vernacularName || rec.species || rec.scientificName || 'Kystart i Arendal',
          scientific: rec.scientificName || '',
          image: media.identifier,
          creator: media.rightsHolder || media.creator || rec.recordedBy || 'Artsobservasjoner / GBIF',
          license: media.license || rec.license || 'CC BY 4.0',
        });
      }
      if (items.length > 0) {
        this.natureCache = items;
        this.status.nature = 'ok';
        return items;
      }
    } catch {
      this.status.nature = 'offline';
    }
    return [];
  }

  /**
   * 7. Geonorge Adresse-API (local Arendal nearest street display strictly inside 3 km)
   */
  async lookupLocalStreet(x, z) {
    const cellKey = `${Math.round(x / 60)}_${Math.round(z / 60)}`;
    if (this.addressCache.has(cellKey)) return this.addressCache.get(cellKey);
    try {
      const { lat, lon } = xzToLL(x, z);
      const url = `https://ws.geonorge.no/adresser/v1/punktsok?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&radius=120&treffPerSide=1`;
      const resp = await this._fetchWithTimeout(url, {}, 4000);
      const data = await resp.json();
      const hit = data?.adresser?.[0];
      if (hit?.adressenavn) {
        const label = hit.adressenavn;
        this.addressCache.set(cellKey, label);
        return label;
      }
    } catch {
      // silent offline fallback
    }
    return null;
  }
}
