'use strict';

// Only for the exact, independently recorded hEX lite RouterOS 7.22.2 lab
// profile. Unset REST flag attributes are omitted, while set flags can be
// represented as "". Never generalize this to other RouterOS versions or
// promote probe pathVerified from this interpretation.
// https://manual.mikrotik.com/docs/developer-guides/api/
// https://manual.mikrotik.com/docs/developer-guides/rest-api/
const LAB_FLAG_PROFILE='routeros_7_22_2_lab';
const FLAG_NAMES=new Set([
 'active','disabled','ecmp','blackhole','unreachable','prohibit',
 'fib','dynamic','invalid','inactive'
]);
function restFlag(row,key,profile=null){
 if(!row||typeof row!=='object'||Array.isArray(row)||!FLAG_NAMES.has(key))
  return null;
 const present=Object.hasOwn(row,key);
 if(!present)return profile===LAB_FLAG_PROFILE?false:null;
 const value=row[key];
 if(value===true||value==='true')return true;
 if(value===false||value==='false')return false;
 if(value===''&&profile===LAB_FLAG_PROFILE)return true;
 return null;
}
module.exports={LAB_FLAG_PROFILE,restFlag};
