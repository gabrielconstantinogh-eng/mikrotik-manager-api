'use strict';
// One connection, stdin/stdout only, executed inside the network-none lab.
// No arbitrary host, port, shell or HTTP destination.
const fs=require('node:fs'),net=require('node:net');
if(!fs.existsSync('/.dockerenv')||fs.readFileSync('/tmp/mkm-process-lab-marker','utf8')!=='MKM_DISPOSABLE_PROCESS_LAB_V1\n'||fs.readFileSync('/proc/net/route','utf8').trim().split('\n').length!==1||process.getuid()===0)process.exit(1);
const socket=net.connect(13001,'127.0.0.1');
socket.setTimeout(60000,()=>socket.destroy());
socket.on('error',()=>{process.exitCode=1;process.stdin.destroy();});
process.stdin.pipe(socket);socket.pipe(process.stdout);
socket.on('close',()=>process.stdin.destroy());
