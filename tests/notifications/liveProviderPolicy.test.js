'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createLiveProviderPolicy}=require('./helpers/liveProviderPolicy');
test('live relay isolates modes, recipients and other Telegram chats',async()=>{
 const calls=[];
 const telegram={getMe:async()=>({id:'12345'}),getUpdates:async()=>[{update_id:1,message:{chat:{id:123,type:'private'},from:{id:123,is_bot:false},text:'/start',secret:'strip'}},{update_id:2,message:{chat:{id:456,type:'private'},from:{id:456,is_bot:false},text:'private'}}],sendMessage:async a=>{calls.push(a);return {messageId:1}}};
 const brevo={sendMessage:async a=>{calls.push(a);return {status:'accepted'}}};
 const call=createLiveProviderPolicy({telegram,brevo,chatId:'123',email:'test@example.org'});
 await assert.rejects(call('publisher','telegram.sendMessage',{chatId:'123',text:'x'}));
 await assert.rejects(call('broker','telegram.getUpdates',{}));
 await assert.rejects(call('broker','telegram.sendMessage',{chatId:'456',text:'x'}));
 await assert.rejects(call('email','brevo.sendMessage',{to:'other@example.org'}));
 assert.deepEqual(await call('telegram-poll','telegram.getUpdates',{}),[{update_id:1,message:{chat:{id:123,type:'private'},from:{id:123,is_bot:false},text:'/start'}},{update_id:2}]);
 await call('broker','telegram.sendMessage',{chatId:'123',text:'x'});
 await call('email','brevo.sendMessage',{to:'test@example.org',subject:'x',text:'x',html:'x'});
 assert.equal(calls.length,2);
});
