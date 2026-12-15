export async function hasPopulatedTestGuard(client) {
  const marker = await client.query("SELECT to_regclass('bar_local.test_guard') AS marker")
  if (!marker.rows[0]?.marker) return false

  const result = await client.query('SELECT EXISTS (SELECT 1 FROM bar_local.test_guard) AS guarded')
  return result.rows[0]?.guarded === true
}
