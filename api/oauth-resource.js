// Tells Claude where to sign in for the LynxOS connector (OAuth protected-resource metadata).
// Served at /.well-known/oauth-protected-resource (see vercel.json rewrites).
export default function handler(req, res) {
  const host = req.headers['x-forwarded-host'] ?? req.headers.host
  res.setHeader('Cache-Control', 'public, max-age=300')
  res.status(200).json({
    resource: `https://${host}/api/mcp`,
    authorization_servers: [`${process.env.VITE_SUPABASE_URL}/auth/v1`],
    bearer_methods_supported: ['header'],
    resource_name: 'LynxOS',
  })
}
