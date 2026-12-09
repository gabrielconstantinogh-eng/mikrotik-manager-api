// Internal contract; no HTTP route, timer, signer or RouterOS command yet.
function createRenewalPlanner(pool,{enabled=false}={}) {
    return {async planDue(){
        const counts={created:0,existing:0,skipped:0};
        if(enabled!==true)return counts;
        const {rows}=await pool.query('SELECT * FROM public.mkm_renewal_candidates()');
        if(!Array.isArray(rows)||rows.length>251)throw Error('INVALID_RENEWAL_WORK_LIST');
        const ids=rows.map(row=>row.reservation_id);
        if(new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||
            !/^[1-9][0-9]{0,18}$/.test(id)||BigInt(id)>9223372036854775807n))
            throw Error('INVALID_RENEWAL_WORK_LIST');
        for(const id of ids){
            const result=await pool.query('SELECT public.mkm_renewal_plan($1::bigint) AS result',[id]);
            const job=result.rows[0]?.result;
            if(job===null){counts.skipped++;continue;}
            if(!job||typeof job.id!=='string'||!/^[1-9][0-9]{0,18}$/.test(job.id)||
                typeof job.created!=='boolean')throw Error('INVALID_RENEWAL_PLAN_RESULT');
            counts[job.created?'created':'existing']++;
        }
        return counts;
    }};
}
module.exports={createRenewalPlanner};
