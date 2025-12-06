// index.js
const express = require('express');
const path = require('path');
const { Pool } = require('pg');

const app = express();
app.use(express.json());

// Serve files from the "public" folder (index.html, etc.)
app.use(express.static(path.join(__dirname, 'public')));

// Allow browser requests from any origin (OK for now, we can tighten later)
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  next();
});



// Postgres connection (LOCAL)
const pool = new Pool({
  host: process.env.PGHOST || 'localhost',
  port: process.env.PGPORT ? Number(process.env.PGPORT) : 5432,
  database: process.env.PGDATABASE || 'gta_pop',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || 'gis'
});

// In the cloud, we’ll set ORS_KEY as an environment variable.
const ORS_KEY = process.env.ORS_KEY || 'eyJvcmciOiI1YjNjZTM1OTc4NTExMTAwMDFjZjYyNDgiLCJpZCI6IjdjM2IzMWNhNmU5ZTRlMTM4YWFjZTE2MGM1MmQ2NDZjIiwiaCI6Im11cm11cjY0In0=';

// POST /isochrone  body: { lat, lng, distance_km }
app.post('/isochrone', async (req, res) => {
  try {
    const { lat, lng, distance_km } = req.body;

    if (typeof lat !== 'number' || typeof lng !== 'number' || typeof distance_km !== 'number') {
      return res.status(400).json({ error: 'lat, lng, distance_km must be numbers' });
    }

    // 1) Call ORS isochrones API (distance-based, meters)
    const rangeMeters = distance_km * 1000;

    const orsRes = await fetch('https://api.openrouteservice.org/v2/isochrones/driving-car', {
      method: 'POST',
      headers: {
        'Authorization': ORS_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        locations: [[lng, lat]],   // [lon, lat]
        range: [rangeMeters],
        range_type: 'distance'
      })
    });

    if (!orsRes.ok) {
      const txt = await orsRes.text();
      console.error('ORS error:', txt);
      return res.status(500).json({ error: 'ORS request failed', details: txt });
    }

    const orsJson = await orsRes.json();
    if (!orsJson.features || orsJson.features.length === 0) {
      return res.status(500).json({ error: 'No isochrone returned from ORS' });
    }

    const isoFeature = orsJson.features[0]; // first isochrone polygon
    const isoGeomJSON = JSON.stringify(isoFeature.geometry);

    // 2) Query PostGIS: intersect isochrone with DA polygons and sum Population
 const sql = `
  WITH iso AS (
    SELECT
      ST_SetSRID(
        ST_GeomFromGeoJSON($1),
        4326
      ) AS geom
  ),
  da_intersections AS (
    SELECT
      -- Remove commas from Population and cast to number
      CAST(
        NULLIF(
          replace(d."Population", ',', ''),
          ''
        ) AS double precision
      ) AS pop_val,
      ST_Intersection(
        ST_Transform(d.geom, 3347),
        ST_Transform(i.geom, 3347)
      ) AS geom_intersect,
      ST_Area(ST_Transform(d.geom, 3347)) AS da_area
    FROM "MajorGTACitiesPopandDA" d
    CROSS JOIN iso i
    WHERE ST_Intersects(d.geom, i.geom)
  )
  SELECT
    SUM(pop_val * ST_Area(geom_intersect) / NULLIF(da_area, 0))::bigint AS population
  FROM da_intersections
  WHERE geom_intersect IS NOT NULL
    AND pop_val IS NOT NULL;
`;


    const pgRes = await pool.query(sql, [isoGeomJSON]);
    const population = pgRes.rows[0].population || 0;

    res.json({
      population,
      isochrone: isoFeature
    });

  } catch (err) {
    console.error('Server error:', err);
    res.status(500).json({ error: 'Server error', details: err.message });
  }
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`API running on http://localhost:${PORT}`);
});

