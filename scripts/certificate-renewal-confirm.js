// Local trusted operator command. Use the intended monitor environment; never
// expose through HTTP, grant sudo to desktop users, or print database errors.
const {runConfirmationCommand}=require('../src/modules/certificates/renewalConfirmationCommand');
async function main(){
    const result=await runConfirmationCommand({args:process.argv.slice(2),env:process.env,
        openPool:()=>require('../src/config/database'),
        createConfirmation:(...args)=>require('../src/modules/certificates/renewalConfirmation').createRenewalConfirmation(...args)});
    console.log(JSON.stringify(result));
    if(!['confirmed','already_confirmed'].includes(result.status))process.exitCode=2;
}
main().catch(()=>{console.error('Renewal confirmation: FAILED_OR_UNKNOWN');process.exitCode=1;});
