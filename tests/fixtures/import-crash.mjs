import {Recovery} from '../../core/recovery.mjs';
const [root, restoreId, phase] = process.argv.slice(2);
new Recovery(root, {checkpoint: p => { if (p === phase) process.kill(process.pid, 'SIGKILL'); }}).importActivate(restoreId);
