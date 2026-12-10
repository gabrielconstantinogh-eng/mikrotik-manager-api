const {id}=require('../provisioning/lifecycleOperator');
async function runBatch({readCursor,next,saveCursor,execute}){
 const cursor=await readCursor();if(cursor!=='0')id(cursor);
 const candidate=await next(cursor);
 if(candidate==null)return {status:'idle'};
 const target=id(candidate);
 // Persist cursor before execution to avoid starvation by a repeatedly failing device.
 await saveCursor(target);
 await execute(target);
 return {status:'processed',id:target};
}
module.exports={runBatch};
