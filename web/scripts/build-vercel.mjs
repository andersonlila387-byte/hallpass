// Builds the website for Vercel, where the server answers on the same address under /v1.
import { build } from 'astro';

process.env.PUBLIC_API_URL = '/';
await build({});
