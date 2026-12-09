'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'

export type LifeReviewInput = {
  review_year: number
  anti_vision_life?: string | null
  vision_life?: string | null
  one_year_lens?: string | null
  one_month_project?: string | null
  daily_levers?: string | null
  constraints?: string | null
  // Zero Audit's two checks with no data signal (leverage, forced-seller
  // risk) — the reviewer's own written answer, not a computed finding.
  no_leverage_confirmed?: boolean | null
  forced_seller_risk?: string | null
}

// Saves the annual ritual's blank-field synthesis as-is — no suggested content,
// no pre-filled answers. If this year's vision/anti-vision were filled in, they
// also become the current pair shown at the top of /metas (that's literally
// what the "evening synthesis" is for).
export async function saveLifeReview(input: LifeReviewInput) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()

  const { error } = await admin
    .from('life_reviews')
    .upsert({
      user_id: user.id,
      review_year: input.review_year,
      anti_vision_life: input.anti_vision_life?.trim() || null,
      vision_life: input.vision_life?.trim() || null,
      one_year_lens: input.one_year_lens?.trim() || null,
      one_month_project: input.one_month_project?.trim() || null,
      daily_levers: input.daily_levers?.trim() || null,
      constraints: input.constraints?.trim() || null,
      no_leverage_confirmed: input.no_leverage_confirmed ?? null,
      forced_seller_risk: input.forced_seller_risk?.trim() || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id,review_year' })

  if (error) return { error: error.message }

  if (input.vision_life?.trim() || input.anti_vision_life?.trim()) {
    await admin
      .from('user_financial_config')
      .update({
        life_vision: input.vision_life?.trim() || null,
        life_anti_vision: input.anti_vision_life?.trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', user.id)
  }

  revalidatePath('/metas')
  revalidatePath('/metas/revision')
  return { error: null }
}
