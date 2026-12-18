// Drawn once at build time from public-domain Natural Earth data (world-atlas).
import type { APIRoute } from 'astro';
import { geoOrthographic, geoPath, geoGraticule10, geoCentroid } from 'd3-geo';
import { feature } from 'topojson-client';
import world from 'world-atlas/countries-110m.json';

const home = 'Nigeria';
const lit = ['Ghana', 'Cameroon', 'Kenya', 'South Africa', 'Egypt', 'Senegal'];

export const GET: APIRoute = () => {
  // Centred south of West Africa so Nigeria sits in the visible top half.
  const projection = geoOrthographic().scale(495).translate([500, 500]).rotate([-12, 17]).precision(0.5);
  const path = geoPath(projection).digits(0);
  const countries = (feature(world as any, (world as any).objects.countries) as any).features as any[];
  const byName = (name: string) => {
    const found = countries.find((c) => c.properties.name === name);
    if (!found) throw new Error(`Unknown country: ${name}`);
    return found;
  };
  const at = (name: string) => projection(geoCentroid(byName(name)) as [number, number])!;

  const all = path({ type: 'FeatureCollection', features: countries } as any);
  const [hx, hy] = at(home);

  // Arcs bow away from the globe's centre so they read as lifted off the surface.
  const arcs = lit.map((name, i) => {
    const [x, y] = at(name);
    const mx = (hx + x) / 2, my = (hy + y) / 2;
    const dist = Math.hypot(x - hx, y - hy);
    const len = Math.hypot(mx - 500, my - 500) || 1;
    const cx = mx + ((mx - 500) / len) * dist * 0.35;
    const cy = my + ((my - 500) / len) * dist * 0.35 - dist * 0.15;
    const d = `M${hx.toFixed(0)} ${hy.toFixed(0)}Q${cx.toFixed(0)} ${cy.toFixed(0)} ${x.toFixed(0)} ${y.toFixed(0)}`;
    const delay = `style="animation-delay:-${(i * 0.45).toFixed(2)}s"`;
    return `<path d="${d}" class="arc"/><path d="${d}" class="spark" pathLength="100" ${delay}/>
<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="6" class="dot"/><circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="6" class="ring" ${delay}/>`;
  }).join('\n');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">
<style>
.arc{fill:none;stroke:#4e5dfe;stroke-width:1.5;opacity:.45}
.spark{fill:none;stroke:#4e5dfe;stroke-width:4;stroke-linecap:round;stroke-dasharray:12 100;animation:run 2.8s linear infinite}
.dot{fill:#4e5dfe;stroke:#fff;stroke-width:2.5}
.ring{fill:none;stroke:#4e5dfe;stroke-width:2;transform-box:fill-box;transform-origin:center;animation:pulse 2.8s ease-out infinite}
.lit{fill:#98b2ff;stroke:#fff;stroke-width:1.5;animation:glow 4s ease-in-out infinite}
@keyframes run{from{stroke-dashoffset:12}to{stroke-dashoffset:-100}}
@keyframes pulse{from{transform:scale(1);opacity:.9}to{transform:scale(4);opacity:0}}
@keyframes glow{50%{fill:#6f86ff}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}.spark,.ring{display:none}}
</style>
<defs>
<radialGradient id="sea" cx="38%" cy="28%" r="75%"><stop offset="0" stop-color="#fff"/><stop offset=".6" stop-color="#e9eef8"/><stop offset="1" stop-color="#bdcbe8"/></radialGradient>
<linearGradient id="fill" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="1000" y2="1000"><stop offset="0" stop-color="#d5ddec"/><stop offset=".5" stop-color="#9aabcb"/><stop offset="1" stop-color="#6f84b3"/></linearGradient>
<path id="land" d="${all}"/>
</defs>
<circle cx="500" cy="500" r="495" fill="url(#sea)"/>
<path d="${path(geoGraticule10())}" fill="none" stroke="#fff" stroke-width="1.5"/>
<use href="#land" x="5" y="7" fill="#5a6f9f" opacity=".22"/>
<use href="#land" fill="url(#fill)" stroke="#fff" stroke-width="1.2"/>
${lit.map((name) => `<path class="lit" d="${path(byName(name))}"/>`).join('')}
<path d="${path(byName(home))}" fill="#ffdb5c" stroke="#fff" stroke-width="2"/>
${arcs}
<circle cx="${hx.toFixed(0)}" cy="${hy.toFixed(0)}" r="9" fill="#0b0f1c" stroke="#fff" stroke-width="3"/>
<circle cx="${hx.toFixed(0)}" cy="${hy.toFixed(0)}" r="9" class="ring" style="stroke:#0b0f1c"/>
</svg>`;
  return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml' } });
};
