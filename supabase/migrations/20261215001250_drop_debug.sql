-- =====================================================================
-- Trasportu e sardigna — pulizia funzioni di debug temporanee
-- Rimuove le RPC di diagnostica create il 15/12 per profilare il routing.
-- =====================================================================

drop function if exists public._dbg_plan_x();
drop function if exists public._dbg_stages();
drop function if exists public._dbg_stage(integer);
drop function if exists public._dbg_guc();
drop function if exists public._dbg_pi(integer);
drop function if exists public._dbg_src();
drop function if exists public._dbg_plan_pi();
drop function if exists public._dbg_count_pi();
