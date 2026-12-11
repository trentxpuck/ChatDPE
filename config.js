// Public settings the browser needs to show the login. These two values are safe to share publicly.
module.exports = (req, res) => {
  res.setHeader("cache-control", "public, max-age=300");
  res.json({ supabaseUrl: process.env.SUPABASE_URL || null, supabaseKey: process.env.SUPABASE_ANON_KEY || null });
};
