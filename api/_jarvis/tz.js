// Must be the FIRST import of api/mcp.js: ES imports run before the importing file's own code, and the app's
// date helpers (src/lib/rules) use local time, so "today" must already be Lisbon when they are first used.
process.env.TZ = 'Europe/Lisbon'
