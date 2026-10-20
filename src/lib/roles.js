import { supabase } from './supabase'

export async function getAuthenticatedUserRole(userId) {
  if (!supabase || !userId) return { role: null, error: new Error('Role lookup is unavailable.') }

  const { data, error } = await supabase
    .from('user_roles')
    .select('role')
    .eq('user_id', userId)
    .maybeSingle()

  return { role: data?.role ?? null, error }
}
